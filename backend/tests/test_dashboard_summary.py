from datetime import date
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

import pytest

from apps.households.models import Household, HouseholdMembership
from apps.wallets.models import AccountIncomeRate
from tests.test_finance import account, payload, post
from tests.test_finance import context as finance_context

context = finance_context
pytestmark = pytest.mark.django_db(transaction=True)


def test_monthly_account_flows_and_liquid_available_balance(context):
    client, _, home, _ = context
    source = account(client, "Efectivo", "100.25")  # opening in September
    target = account(client, "Banco", "0")
    empty = account(client, "Sin movimientos", "0")
    archived = account(client, "Archivada", "500")
    other = post(
        client,
        "accounts",
        {
            "name": "No líquida",
            "kind": "other",
            "opening_balance": "700",
            "opening_date": "2026-10-01",
        },
    ).data["id"]
    client.patch(
        f"/api/v1/accounts/{archived}/",
        {"is_active": False},
        format="json",
        HTTP_IDEMPOTENCY_KEY=str(uuid4()),
    )
    for kind, amount, extra in [
        ("income", "50.10", {}),
        ("expense", "20.05", {}),
        ("transfer", "30.00", {"destination_id": target}),
        ("income", "40.00", {"effective_date": "2026-09-30"}),
        ("expense", "80.00", {"effective_date": "2026-11-01"}),
    ]:
        assert (
            post(client, "transactions", payload(home, source, kind, amount, **extra)).status_code
            == 201
        )
    summary = client.get("/api/v1/dashboard/summary/?month=2026-10").data
    assert summary["available_balances"] == [{"currency": "ARS", "amount": "90.30"}]
    assert summary["balance"] == "1290.30"  # compatibility: includes archived/other
    assert (summary["income"], summary["expense"], summary["net"]) == ("50.10", "20.05", "30.05")
    rows = {row["id"]: row for row in summary["accounts"]}
    assert rows[source]["month"] == "2026-10"
    assert rows[source]["balance"] == "60.30"
    assert rows[source]["monthly_inflow"] == "50.10"
    assert rows[source]["monthly_income"] == "50.10"
    assert rows[source]["monthly_outflow"] == "50.05"
    assert rows[source]["monthly_expense"] == "20.05"
    assert rows[source]["monthly_transfer_out"] == "30.00"
    assert rows[target]["monthly_inflow"] == "30.00"
    assert rows[target]["monthly_income"] == "0.00"
    assert rows[target]["monthly_transfer_in"] == "30.00"
    assert rows[empty]["balance"] == "0.00"
    assert rows[empty]["monthly_inflow"] == rows[empty]["monthly_outflow"] == "0.00"
    assert rows[other]["monthly_opening"] == rows[other]["monthly_inflow"] == "700.00"
    assert rows[other]["monthly_income"] == "0.00"
    detail = client.get(f"/api/v1/accounts/{source}/?month=2026-10").data
    assert {key: value for key, value in detail.items() if key != "usage_count"} == {
        key: value for key, value in rows[source].items() if key != "usage_count"
    }
    september = client.get(f"/api/v1/accounts/{source}/?month=2026-09").data
    assert september["monthly_opening"] == "100.25"
    assert september["monthly_inflow"] == "140.25"
    assert september["monthly_income"] == "40.00"
    assert september["balance"] == "60.30"
    november = client.get("/api/v1/dashboard/summary/?month=2026-11").data
    assert november["available_balances"] == summary["available_balances"]
    assert (november["income"], november["expense"], november["net"]) == ("0.00", "80.00", "-80.00")


def test_kpis_reflect_corrections_voids_archival_and_household(context):
    client, user, home, _ = context
    source = account(client, opening="10.00")
    income = post(client, "transactions", payload(home, source, "income", "100.01")).data
    expense = post(client, "transactions", payload(home, source, "expense", "20.02")).data
    response = client.patch(
        f"/api/v1/transactions/{expense['id']}/",
        {"amount": "30.03", "expected_revision": 1},
        format="json",
        HTTP_IDEMPOTENCY_KEY=str(uuid4()),
    )
    assert response.status_code == 200
    assert (
        post(client, f"transactions/{income['id']}/void", {"expected_revision": 1}).status_code
        == 200
    )
    summary = client.get("/api/v1/dashboard/summary/?month=2026-10").data
    assert (summary["income"], summary["expense"], summary["net"]) == ("0.00", "30.03", "-30.03")
    assert summary["available_balances"][0]["amount"] == "-20.03"
    source_data = client.get(f"/api/v1/accounts/{source}/?month=2026-10").data
    assert source_data["monthly_income"] == source_data["monthly_inflow"] == "0.00"
    assert source_data["monthly_outflow"] == source_data["monthly_expense"] == "30.03"
    assert (
        post(client, f"transactions/{expense['id']}/void", {"expected_revision": 2}).status_code
        == 200
    )
    assert client.get("/api/v1/dashboard/summary/?month=2026-10").data["expense"] == "0.00"
    other = Household.objects.create(name="Otro hogar")
    HouseholdMembership.objects.create(user=user, household=other, role="owner")
    session = client.session
    session["active_household_id"] = str(other.pk)
    session.save()
    summary = client.get("/api/v1/dashboard/summary/?month=2026-10").data
    assert summary["available_balances"] == [{"currency": "ARS", "amount": "0.00"}]
    assert summary["accounts"] == []
    assert summary["income"] == summary["expense"] == summary["net"] == "0.00"
    assert client.get(f"/api/v1/accounts/{source}/?month=2026-10").status_code == 404
    assert client.get("/api/v1/accounts/?month=2026-10").data["results"] == []


def test_card_payment_is_outflow_not_a_second_expense(context):
    from tests.test_credit_cards import card, purchase

    client, _, home, _ = context
    source = account(client, opening="200")
    row = purchase(client, home, card(client)).data["installments"][0]
    assert (
        post(
            client,
            f"card-installments/{row['id']}/pay",
            {"account_id": source, "effective_date": "2026-03-01"},
        ).status_code
        == 200
    )
    february = client.get("/api/v1/dashboard/summary/?month=2026-02").data
    march = client.get("/api/v1/dashboard/summary/?month=2026-03").data
    assert february["expense"] == march["expense"] == "16.67"  # purchase installments only
    details = client.get(f"/api/v1/accounts/{source}/?month=2026-03").data
    assert details["monthly_card_payments"] == details["monthly_outflow"] == "16.67"
    assert details["monthly_income"] == details["monthly_expense"] == "0.00"
    assert details["balance"] == february["available_balances"][0]["amount"] == "183.33"
    assert march["general_available"] == "183.33"


def test_financial_intervals_group_same_day_and_recalculate(context):
    client, user, home, _ = context
    source = account(client, "Cámara", "100")
    target = account(client, "Gremio", "0")
    for day, kind, amount, account_id, extra in [
        ("2026-10-02", "expense", "10", None, {}),
        ("2026-10-05", "income", "30", source, {"recurring_income_month": "2026-10"}),
        ("2026-10-05", "income", "20", target, {"recurring_income_month": "2026-10"}),
        ("2026-10-05", "expense", "5", source, {}),
        ("2026-10-10", "income", "7", source, {}),
        ("2026-10-15", "income", "40", target, {"recurring_income_month": "2026-10"}),
        ("2026-10-20", "expense", "3", None, {}),
    ]:
        if extra:
            from apps.wallets.models import AccountIncomeRate

            AccountIncomeRate.objects.get_or_create(
                account_id=account_id,
                effective_month=date(2026, 10, 1),
                defaults={"amount": "100"},
            )
        result = post(
            client,
            "transactions",
            payload(
                home,
                account_id,
                kind,
                amount,
                effective_date=day,
                **extra,
            ),
        )
        assert result.status_code == 201, result.data
        if day == "2026-10-20":
            last = result.data
    with patch("apps.transactions.views.timezone.localdate", return_value=date(2026, 10, 25)):
        summary = client.get("/api/v1/dashboard/summary/?month=2026-10").data
        intervals = summary["financial_intervals"]
        assert len(intervals) == 3
        assert [row["expense"] for row in intervals] == ["10.00", "5.00", "3.00"]
        assert intervals[0]["opening"] == "100.00" and intervals[0]["closing"] == "90.00"
        assert intervals[1]["sources"] == ["Cámara", "Gremio"]
        assert intervals[1]["income"] == "57.00" and intervals[1]["closing"] == "142.00"
        assert intervals[2]["opening"] == "142.00" and intervals[2]["closing"] == "179.00"
        assert intervals[2]["end"] == "2026-10-25"
        assert summary["general_available"] == intervals[-1]["closing"]
        assert summary["expense"] == "18.00"
        assert (
            post(client, f"transactions/{last['id']}/void", {"expected_revision": 1}).status_code
            == 200
        )
        changed = client.get("/api/v1/dashboard/summary/?month=2026-10").data
        assert changed["financial_intervals"][-1]["closing"] == "182.00"
        other = Household.objects.create(name="Otro")
        HouseholdMembership.objects.create(user=user, household=other, role="owner")
        session = client.session
        session["active_household_id"] = str(other.pk)
        session.save()
        assert (
            client.get("/api/v1/dashboard/summary/?month=2026-10").data["financial_intervals"][0][
                "closing"
            ]
            == "0.00"
        )


def test_general_available_accumulates_real_flows_and_unassigned_expenses(context):
    client, user, home, _ = context
    source = account(client, "Efectivo", "100")
    target = account(client, "Banco", "0")
    other = post(
        client,
        "accounts",
        {
            "name": "Otra",
            "kind": "other",
            "opening_balance": "30",
            "opening_date": "2026-09-01",
        },
    ).data["id"]
    assert (
        client.patch(
            f"/api/v1/accounts/{other}/",
            {"is_active": False},
            format="json",
            HTTP_IDEMPOTENCY_KEY=str(uuid4()),
        ).status_code
        == 200
    )
    assert (
        post(
            client,
            "transfers",
            payload(
                home,
                source,
                "transfer",
                "20",
                destination_id=target,
            ),
        ).status_code
        == 201
    )
    unassigned = post(
        client,
        "transactions",
        payload(
            home,
            None,
            "expense",
            "40",
            effective_date="2026-09-25",
        ),
    ).data
    assert (
        post(
            client,
            "transactions",
            payload(
                home,
                source,
                "expense",
                "10",
            ),
        ).status_code
        == 201
    )
    assert (
        post(
            client,
            "transactions",
            payload(
                home,
                source,
                "income",
                "1000",
                effective_date="2028-01-01",
            ),
        ).status_code
        == 201
    )
    for month in ["2026-09", "2026-10", "2027-01"]:
        summary = client.get("/api/v1/dashboard/summary/", {"month": month}).data
        assert summary["general_available"] == "80.00"
    path = f"/api/v1/transactions/{unassigned['id']}/"
    assigned = client.patch(
        path,
        {"account_id": source, "expected_revision": 1},
        format="json",
        HTTP_IDEMPOTENCY_KEY=str(uuid4()),
    )
    assert assigned.status_code == 200
    assert client.get("/api/v1/dashboard/summary/").data["general_available"] == "80.00"
    corrected = client.patch(
        path,
        {"account_id": None, "amount": "150", "expected_revision": 2},
        format="json",
        HTTP_IDEMPOTENCY_KEY=str(uuid4()),
    )
    assert corrected.status_code == 200
    assert client.get("/api/v1/dashboard/summary/").data["general_available"] == "-30.00"
    assert (
        post(client, f"transactions/{unassigned['id']}/void", {"expected_revision": 3}).status_code
        == 200
    )
    assert client.get("/api/v1/dashboard/summary/").data["general_available"] == "120.00"
    other_home = Household.objects.create(name="Otro")
    HouseholdMembership.objects.create(user=user, household=other_home, role="owner")
    session = client.session
    session["active_household_id"] = str(other_home.pk)
    session.save()
    assert client.get("/api/v1/dashboard/summary/").data["general_available"] == "0.00"


def test_period_defaults_validation_and_decimal_precision(context):
    client, _, _, _ = context
    source = account(client, opening="9999999999999999.99")
    with patch("apps.transactions.services.timezone.localdate", return_value=date(2026, 12, 31)):
        assert client.get("/api/v1/dashboard/summary/").data["month"] == "2026-12"
        assert client.get(f"/api/v1/accounts/{source}/").data["month"] == "2026-12"
    summary = client.get("/api/v1/dashboard/summary/?month=2026-09").data
    assert summary["available_balances"][0]["amount"] == "9999999999999999.99"
    assert Decimal(summary["income"]) == 0  # opening is not income
    for month in ["2026-13", "2026-00", "2026-1", "bad", "0000-01", "9999-12", ""]:
        assert client.get("/api/v1/dashboard/summary/", {"month": month}).status_code == 400
        assert client.get("/api/v1/accounts/", {"month": month}).status_code == 400


def test_recurring_account_income_effective_months_and_confirmed_movements(context):
    client, _, home, membership = context
    with patch("apps.transactions.services.timezone.localdate", return_value=date(2026, 9, 10)):
        created = post(
            client,
            "accounts",
            {
                "name": "Banco",
                "kind": "bank",
                "recurring_income_month": "2026-09",
                "recurring_income_amount": "100.25",
            },
        )
    assert created.status_code == 201, created.data
    source = created.data["id"]
    path = f"/api/v1/accounts/{source}/"

    def change(month, amount, key=None, **fields):
        return client.patch(
            path,
            {"recurring_income_month": month, "recurring_income_amount": amount, **fields},
            format="json",
            HTTP_IDEMPOTENCY_KEY=str(key or uuid4()),
        )

    def summary(month):
        response = client.get("/api/v1/dashboard/summary/", {"month": month})
        assert response.status_code == 200, response.data
        return response.data

    with patch("apps.transactions.services.timezone.localdate", return_value=date(2026, 10, 10)):
        assert summary("2026-10")["pending_recurring_income"] == "100.25"
        assert change("2026-09", "200", name="Rechazado").status_code == 400
        assert client.get(path).data["name"] == "Banco"
        assert change("2026-10", "125.50", name="Sueldo").status_code == 200
        assert summary("2026-09")["pending_recurring_income"] == "100.25"
        assert summary("2026-10")["pending_recurring_income"] == "125.50"
        assert summary("2026-11")["pending_recurring_income"] == "125.50"
        key = uuid4()
        assert change("2026-12", "150.75", key).status_code == 200
        assert change("2026-12", "150.75", key).status_code == 200
        assert change("2027-02", "0").status_code == 200
        assert summary("2026-11")["pending_recurring_income"] == "125.50"
        assert summary("2026-12")["pending_recurring_income"] == "150.75"
        assert summary("2027-01")["pending_recurring_income"] == "150.75"
        assert summary("2027-02")["pending_recurring_income"] == "0.00"
        assert client.get("/api/v1/transactions/").data["count"] == 0
        assert client.get(path, {"month": "2026-11"}).data["recurring_income_amount"] == "125.50"
        received = post(
            client,
            "transactions",
            payload(
                home,
                source,
                "income",
                "120.00",
                recurring_income_month="2026-10",
                recurring_income_final=True,
            ),
        )
        assert received.status_code == 201, received.data
        assert change("2026-10", "130.00").status_code == 200
        october = summary("2026-10")
        assert october["accounts"][0]["name"] == "Sueldo"
        assert october["accounts"][0]["recurring_income_amount"] == "130.00"
        assert october["income"] == october["balance"] == "120.00"
        assert october["pending_recurring_income"] == "0.00"
        assert october["recent"][0]["id"] == received.data["id"]
        assert october["recent"][0]["revision"] == 1
        assert client.get("/api/v1/transactions/").data["count"] == 1
        assert summary("2026-11")["pending_recurring_income"] == "130.00"
        assert AccountIncomeRate.objects.filter(account_id=source).count() == 4

        membership.role = "member"
        membership.save(update_fields=["role"])
        assert change("2026-11", "200.00").status_code == 403
        membership.role = "owner"
        membership.save(update_fields=["role"])
        other = Household.objects.create(name="Otro hogar")
        HouseholdMembership.objects.create(user=membership.user, household=other, role="owner")
        session = client.session
        session["active_household_id"] = str(other.pk)
        session.save()
        assert change("2026-11", "200.00").status_code == 404
        assert summary("2026-11")["pending_recurring_income"] == "0.00"


def test_existing_and_new_accounts_use_effective_rates_without_inference(context):
    client, user, home, _ = context
    legacy = account(client, "Gremio", opening="345000")
    with patch("apps.transactions.services.timezone.localdate", return_value=date(2026, 10, 1)):
        created = post(
            client,
            "accounts",
            {
                "name": "Cámara",
                "kind": "bank",
                "recurring_income_month": "2026-10",
                "recurring_income_amount": "1000",
            },
        )
        assert created.status_code == 201, created.data
        current = client.get("/api/v1/dashboard/summary/?month=2026-10").data
        rows = {row["name"]: row for row in current["accounts"]}
        assert rows["Gremio"]["recurring_income_amount"] is None
        assert rows["Gremio"]["pending_recurring_income"] == "0.00"
        assert rows["Cámara"]["recurring_income_amount"] == "1000.00"
        assert current["projected_income"] == "1000.00"
        for month, amount in [("2026-10", "0"), ("2026-11", "500"), ("2027-01", "600")]:
            response = client.patch(
                f"/api/v1/accounts/{legacy}/",
                {"recurring_income_month": month, "recurring_income_amount": amount},
                format="json",
                HTTP_IDEMPOTENCY_KEY=str(uuid4()),
            )
            assert response.status_code == 200, response.data
        october = client.get("/api/v1/dashboard/summary/?month=2026-10").data
        assert {row["name"]: row["recurring_income_amount"] for row in october["accounts"]} == {
            "Cámara": "1000.00",
            "Gremio": "0.00",
        }
        assert (
            client.get("/api/v1/dashboard/summary/?month=2026-09").data["projected_income"]
            == "0.00"
        )
        november = client.get("/api/v1/dashboard/summary/?month=2026-11").data
        assert november["projected_income"] == "1500.00"
        january = client.get("/api/v1/dashboard/summary/?month=2027-01").data
        assert january["projected_income"] == "1600.00"
        received = post(
            client,
            "transactions",
            payload(
                home,
                legacy,
                "income",
                "200",
                effective_date="2026-11-15",
                recurring_income_month="2026-11",
            ),
        )
        assert received.status_code == 201, received.data
        november = client.get("/api/v1/dashboard/summary/?month=2026-11").data
        assert november["income"] == "200.00"
        assert november["pending_recurring_income"] == "1300.00"
        assert november["projected_income"] == "1500.00"
        other = Household.objects.create(name="Otro")
        HouseholdMembership.objects.create(user=user, household=other, role="owner")
        session = client.session
        session["active_household_id"] = str(other.pk)
        session.save()
        assert client.get("/api/v1/dashboard/summary/?month=2026-11").data["accounts"] == []


def test_income_rate_migration_preserves_preexisting_account():
    from django.db import connection
    from django.db.migrations.executor import MigrationExecutor

    executor = MigrationExecutor(connection)
    targets = executor.loader.graph.leaf_nodes()
    executor.migrate([("wallets", "0001_initial")])
    old_apps = executor.loader.project_state([("wallets", "0001_initial")]).apps
    household = old_apps.get_model("households", "Household").objects.create(name="Anterior")
    legacy = old_apps.get_model("wallets", "FinancialAccount").objects.create(
        household_id=household.pk, name="Gremio anterior", kind="bank"
    )
    executor = MigrationExecutor(connection)
    executor.migrate(targets)
    from apps.transactions.services import accounts, monthly_period

    row = accounts(household.pk, monthly_period("2026-10")).get(pk=legacy.pk)
    assert row.name == "Gremio anterior"
    assert row.recurring_income_amount is None
    assert row.pending_recurring_income == 0


def test_confirm_income_uses_pending_and_prevents_duplicate_or_unreconciled(context):
    client, user, home, _ = context
    with patch("apps.transactions.services.timezone.localdate", return_value=date(2026, 10, 10)):
        ids = []
        for name, amount in [("Cámara", "1000"), ("Gremio", "500")]:
            response = post(
                client,
                "accounts",
                {
                    "name": name,
                    "kind": "bank",
                    "recurring_income_month": "2026-10",
                    "recurring_income_amount": amount,
                },
            )
            assert response.status_code == 201, response.data
            ids.append(response.data["id"])
        partial = post(
            client,
            "transactions",
            payload(
                home,
                ids[0],
                "income",
                "300",
                recurring_income_month="2026-10",
            ),
        )
        assert partial.status_code == 201
        key = uuid4()
        data = {"account_id": ids[0], "month": "2026-10"}
        result = post(client, "dashboard/current-income", data, key)
        assert result.status_code == 201, result.data
        assert result.data["amount"] == "700.00"
        assert result.data["recurring_income_final"] is True
        assert post(client, "dashboard/current-income", data, key).data["id"] == result.data["id"]
        assert post(client, "dashboard/current-income", data).status_code == 400
        summary = client.get("/api/v1/dashboard/summary/?month=2026-10").data
        assert summary["income"] == "1000.00"
        assert summary["pending_recurring_income"] == "500.00"
        assert summary["projected_income"] == "1500.00"
        assert summary["general_available"] == "1000.00"
        extra = post(client, "transactions", payload(home, ids[1], "income", "50"))
        assert extra.status_code == 201
        second = {"account_id": ids[1], "month": "2026-10"}
        assert post(client, "dashboard/current-income", second).status_code == 400
        assert (
            post(client, "dashboard/current-income", {**second, "month": "2026-09"}).status_code
            == 400
        )
        assert (
            post(
                client, f"transactions/{extra.data['id']}/void", {"expected_revision": 1}
            ).status_code
            == 200
        )
        assert post(client, "dashboard/current-income", second).status_code == 201
        assert client.get("/api/v1/dashboard/summary/").data["general_available"] == "1500.00"
        other = Household.objects.create(name="Otro")
        HouseholdMembership.objects.create(user=user, household=other, role="owner")
        session = client.session
        session["active_household_id"] = str(other.pk)
        session.save()
        assert post(client, "dashboard/current-income", second).status_code == 404


def test_concurrent_income_confirmations_create_one_movement(context):
    from concurrent.futures import ThreadPoolExecutor

    from django.db import close_old_connections
    from rest_framework.exceptions import ValidationError

    from apps.transactions.models import FinancialTransaction
    from apps.transactions.services import write

    client, user, home, _ = context
    with patch("apps.transactions.services.timezone.localdate", return_value=date(2026, 10, 10)):
        created = post(
            client,
            "accounts",
            {
                "name": "Sueldo",
                "kind": "bank",
                "recurring_income_month": "2026-10",
                "recurring_income_amount": "500",
            },
        )
        assert created.status_code == 201
        data = {"account_id": created.data["id"], "month": "2026-10"}

        def confirm(_):
            close_old_connections()
            try:
                write(user, home.pk, uuid4(), "income.confirm", data)
                return "ok"
            except ValidationError:
                return "closed"
            finally:
                close_old_connections()

        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(confirm, range(2))) == ["closed", "ok"]
        assert FinancialTransaction.objects.filter(household=home, type="income").count() == 1


def test_reconciliation_counts_only_linked_receipts_and_recalculates_on_correction(context):
    client, _, home, _ = context
    with patch("apps.transactions.services.timezone.localdate", return_value=date(2026, 9, 10)):
        created = post(
            client,
            "accounts",
            {
                "name": "Banco",
                "kind": "bank",
                "recurring_income_month": "2026-09",
                "recurring_income_amount": "100.00",
            },
        )
    assert created.status_code == 201, created.data
    source = created.data["id"]

    def receive(amount, **fields):
        response = post(client, "transactions", payload(home, source, "income", amount, **fields))
        assert response.status_code == 201, response.data
        return response.data

    def totals(month, real, pending, projected):
        result = client.get("/api/v1/dashboard/summary/", {"month": month})
        assert result.status_code == 200, result.data
        assert (
            result.data["income"],
            result.data["pending_recurring_income"],
            result.data["projected_income"],
        ) == (real, pending, projected)
        assert result.data["accounts"][0]["pending_recurring_income"] == pending

    extraordinary = receive("100.00", description="Bono")
    assert extraordinary["recurring_income_month"] is None
    totals("2026-10", "100.00", "100.00", "200.00")
    partial = receive("30.00", recurring_income_month="2026-10")
    totals("2026-10", "130.00", "70.00", "200.00")
    receive("20.00", recurring_income_month="2026-10")
    totals("2026-10", "150.00", "50.00", "200.00")

    final = receive("40.00", recurring_income_month="2026-10", recurring_income_final=True)
    totals("2026-10", "190.00", "0.00", "190.00")
    assert (
        post(client, f"transactions/{final['id']}/void", {"expected_revision": 1}).status_code
        == 200
    )
    totals("2026-10", "150.00", "50.00", "200.00")
    corrected = client.patch(
        f"/api/v1/transactions/{partial['id']}/",
        {"amount": "80.00", "expected_revision": 1},
        format="json",
        HTTP_IDEMPOTENCY_KEY=str(uuid4()),
    )
    assert corrected.status_code == 200, corrected.data
    assert corrected.data["recurring_income_month"] == "2026-10"
    totals("2026-10", "200.00", "0.00", "200.00")

    receive("115.00", effective_date="2026-12-02", recurring_income_month="2026-11")
    totals("2026-09", "0.00", "100.00", "100.00")
    totals("2026-11", "0.00", "0.00", "0.00")
    totals("2026-12", "115.00", "100.00", "215.00")
    for invalid in [
        {"recurring_income_month": "2026-08"},
        {"recurring_income_final": True},
        {"recurring_income_month": "2026-13"},
    ]:
        response = post(client, "transactions", payload(home, source, "income", "10", **invalid))
        assert response.status_code == 400, response.data


def test_purchase_summary_counts_full_and_partial_payments_without_truncation(context):
    from tests.test_commitments import financed
    from tests.test_credit_cards import card, purchase

    client, _, home, _ = context
    source = account(client, opening="200")
    card_id = card(client)
    bought = financed(client, home).data
    first, second = bought["installments"][:2]
    assert (
        post(
            client,
            f"card-installments/{first['id']}/pay",
            {"account_id": source, "effective_date": "2026-10-10"},
        ).status_code
        == 200
    )
    assert (
        post(
            client,
            f"card-installments/{second['id']}/pay",
            {"account_id": source, "amount": "5.00", "effective_date": "2026-10-10"},
        ).status_code
        == 200
    )
    for _ in range(8):
        assert purchase(client, home, card_id).status_code == 201
    summary = client.get("/api/v1/dashboard/summary/?month=2026-10").data
    assert len(summary["installment_purchases"]) == 9
    row = next(row for row in summary["installment_purchases"] if row["id"] == bought["id"])
    assert row == {
        "id": bought["id"],
        "description": "Bicicleta",
        "card_name": None,
        "creditor": "Bicicletería",
        "amount": "100.00",
        "installments_count": 3,
        "paid_installments": 1,
        "remaining_installments": 2,
        "paid_amount": "38.34",
        "pending_amount": "61.66",
    }
    # Purchase progress is current regardless of the selected economic month.
    assert (
        client.get("/api/v1/dashboard/summary/?month=2026-02").data["installment_purchases"]
        == summary["installment_purchases"]
    )
    for installment in bought["installments"][1:]:
        assert (
            post(
                client,
                f"card-installments/{installment['id']}/pay",
                {"account_id": source, "effective_date": "2026-10-10"},
            ).status_code
            == 200
        )
    completed = client.get("/api/v1/dashboard/summary/?month=2026-10").data
    row = next(row for row in completed["installment_purchases"] if row["id"] == bought["id"])
    assert row["paid_installments"] == 3 and row["remaining_installments"] == 0
    assert row["paid_amount"] == "100.00" and row["pending_amount"] == "0.00"
    other = Household.objects.create(name="Otro hogar")
    HouseholdMembership.objects.create(user=context[1], household=other, role="owner")
    session = client.session
    session["active_household_id"] = str(other.pk)
    session.save()
    assert (
        client.get("/api/v1/dashboard/summary/?month=2026-10").data["installment_purchases"] == []
    )
