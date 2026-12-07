from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from django.db import IntegrityError, connection, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.categories.models import Category
from apps.households.models import Household, HouseholdDeletionEvent, HouseholdMembership
from apps.transactions.models import FinancialTransaction
from tests.test_commitments import financed, recurring
from tests.test_credit_cards import card, purchase
from tests.test_finance import account, payload, post
from tests.test_finance import context as finance_context

context = finance_context
pytestmark = pytest.mark.django_db(transaction=True)


def delete(client, home, name):
    return client.post(f"/api/v1/households/{home.pk}/delete/", {"name": name}, format="json")


def test_deletes_full_household_and_preserves_other_households_and_security_event(context):
    client, user, home, _ = context
    source = account(client)
    assert post(client, "transactions", payload(home, source)).status_code == 201
    assert post(client, "transactions", payload(home, None, "expense", "5")).status_code == 201
    card_id = card(client)
    bought = purchase(client, home, card_id)
    assert bought.status_code == 201
    assert (
        post(
            client,
            f"card-installments/{bought.data['installments'][0]['id']}/pay",
            {
                "account_id": source,
                "effective_date": "2026-10-01",
            },
        ).status_code
        == 200
    )
    financed_purchase = financed(client, home)
    assert financed_purchase.status_code == 201
    assert (
        post(
            client,
            f"card-installments/{financed_purchase.data['installments'][0]['id']}/pay",
            {
                "account_id": source,
                "amount": "10",
                "effective_date": "2026-10-01",
            },
        ).status_code
        == 200
    )
    rule = recurring(client, home, source)
    assert rule.status_code == 201
    assert (
        post(
            client,
            f"recurring-occurrences/{rule.data['occurrences'][0]['id']}/pay",
            {
                "account_id": source,
                "effective_date": "2026-10-01",
            },
        ).status_code
        == 200
    )
    assert (
        client.patch(
            f"/api/v1/accounts/{source}/",
            {
                "recurring_income_amount": "500",
                "recurring_income_month": timezone.localdate().strftime("%Y-%m"),
            },
            format="json",
            HTTP_IDEMPOTENCY_KEY=str(uuid4()),
        ).status_code
        == 200
    )
    other = Household.objects.create(name="Otro hogar")
    HouseholdMembership.objects.create(user=user, household=other, role="owner")
    member = User.objects.create_user("member-delete@example.com")
    HouseholdMembership.objects.create(user=member, household=home, role="member")
    second = APIClient()
    second.force_login(member)
    session = second.session
    session["active_household_id"] = str(home.pk)
    session.save()
    assert delete(client, home, "incorrecto").status_code == 400
    assert Household.objects.filter(pk=home.pk).exists()
    assert delete(client, home, home.name).status_code == 204
    assert not Household.objects.filter(pk=home.pk).exists()
    assert not FinancialTransaction.objects.filter(household_id=home.pk).exists()
    assert Household.objects.filter(pk=other.pk).exists()
    assert User.objects.filter(pk__in=[user.pk, member.pk]).count() == 2
    event = HouseholdDeletionEvent.objects.get(household_id=home.pk)
    assert event.actor_id == user.pk
    with pytest.raises(IntegrityError), transaction.atomic():
        HouseholdDeletionEvent.objects.filter(pk=event.pk).delete()
    assert second.get("/api/v1/dashboard/summary/").status_code in (400, 404)
    assert second.get("/api/v1/auth/me/").data["activeHousehold"] is None
    assert client.get("/api/v1/auth/me/").data["activeHousehold"]["id"] == str(other.pk)


@pytest.mark.parametrize("role", ["admin", "member", "limited_entry"])
def test_only_owner_can_delete_household(context, role):
    client, _, home, membership = context
    membership.role = role
    membership.save(update_fields=["role"])
    assert delete(client, home, home.name).status_code == 403
    assert Household.objects.filter(pk=home.pk).exists()
    assert not HouseholdDeletionEvent.objects.filter(household_id=home.pk).exists()


def test_outsider_cannot_delete_and_empty_home_can_be_recreated(context):
    client, user, home, _ = context
    outsider = APIClient()
    outsider.force_login(User.objects.create_user("outsider-delete@example.com"))
    assert delete(outsider, home, home.name).status_code == 404
    assert delete(client, home, home.name).status_code == 204
    assert User.objects.filter(pk=user.pk).exists()
    response = client.post("/api/v1/households/", {"name": "Nuevo"}, format="json")
    assert response.status_code == 201


def test_failure_rolls_back_all_financial_deletion(context):
    client, _, home, _ = context
    source = account(client)
    operation = post(client, "transactions", payload(home, source)).data
    with connection.cursor() as cursor:
        cursor.execute(
            """
            CREATE FUNCTION test_reject_wallet_delete() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'forced failure' USING ERRCODE='23514'; END $$;
            CREATE TRIGGER test_reject_wallet_delete BEFORE DELETE ON wallets_financialaccount
            FOR EACH ROW EXECUTE FUNCTION test_reject_wallet_delete();
        """
        )
    try:
        with pytest.raises(IntegrityError):
            delete(client, home, home.name)
    finally:
        with connection.cursor() as cursor:
            cursor.execute("DROP TRIGGER test_reject_wallet_delete ON wallets_financialaccount")
            cursor.execute("DROP FUNCTION test_reject_wallet_delete()")
    assert Household.objects.filter(pk=home.pk).exists()
    assert FinancialTransaction.objects.filter(pk=operation["id"]).exists()
    assert Category.objects.filter(household=home).exists()
    assert HouseholdMembership.objects.filter(household=home).exists()
    assert not HouseholdDeletionEvent.objects.filter(household_id=home.pk).exists()
    assert client.get("/api/v1/dashboard/summary/").status_code == 200


def test_deletion_scope_does_not_remove_other_household_history(context):
    client, user, home, _ = context
    other = Household.objects.create(name="Otro")
    HouseholdMembership.objects.create(user=user, household=other, role="owner")
    source = account(client)
    operation = post(client, "transactions", payload(home, source)).data
    with pytest.raises(IntegrityError), transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT set_config('gastio.deleting_household', %s, true)", [str(other.pk)]
            )
            cursor.execute(
                "DELETE FROM transactions_financialtransaction WHERE id = %s",
                [operation["id"]],
            )
    assert FinancialTransaction.objects.filter(pk=operation["id"]).exists()
    with pytest.raises(IntegrityError), transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT set_config('gastio.deleting_household', %s, true)", [str(home.pk)]
            )
            cursor.execute(
                "DELETE FROM transactions_financialtransaction WHERE id = %s",
                [operation["id"]],
            )
    assert FinancialTransaction.objects.filter(pk=operation["id"]).exists()


def test_delete_serializes_with_financial_write(context):
    from django.db import close_old_connections
    from rest_framework.exceptions import NotFound

    from apps.households.services import delete_household
    from apps.transactions.services import write

    client, user, home, _ = context
    source = account(client)
    barrier = Barrier(2)

    def remove():
        close_old_connections()
        try:
            barrier.wait()
            delete_household(user, home.pk, home.name)
        finally:
            close_old_connections()

    def update():
        close_old_connections()
        try:
            barrier.wait()
            try:
                write(user, home.pk, uuid4(), "account.update", {"name": "Actualizada"}, source)
            except NotFound:
                pass
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(remove), executor.submit(update)]
        for future in futures:
            future.result()
    assert not Household.objects.filter(pk=home.pk).exists()
    assert not FinancialTransaction.objects.filter(household_id=home.pk).exists()
