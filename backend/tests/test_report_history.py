from datetime import date
from uuid import uuid4

import pytest

from apps.categories.models import Category
from apps.households.models import Household, HouseholdMembership
from tests.test_finance import account, payload, post
from tests.test_finance import context as finance_context

context = finance_context
pytestmark = pytest.mark.django_db(transaction=True)
URL = "/api/v1/reports/history/"


@pytest.fixture(autouse=True)
def today(monkeypatch):
    monkeypatch.setattr("django.utils.timezone.localdate", lambda: date(2026, 10, 20))


def test_empty_validation_and_permissions(context):
    client, user, home, membership = context
    empty = client.get(URL)
    assert empty.status_code == 200, empty.data
    assert empty.data["results"] == []
    assert empty.data["summary"]["amount"] == "0.00"
    for query in [
        {"page": "0"},
        {"page_size": "101"},
        {"ordering": "random"},
        {"account_id": "invalid"},
        {"record_type": "transfer"},
        {"payment_status": "late"},
        {"min_amount": "10", "max_amount": "5"},
        {"account_id": str(uuid4()), "unassigned": "true"},
        {"unknown": "x"},
        {"period": "custom", "start": "2026-10-01"},
    ]:
        assert client.get(URL, query).status_code == 400, query
    other = Household.objects.create(name="Otro")
    HouseholdMembership.objects.create(user=user, household=other, role="owner")
    foreign = Category.objects.create(
        household=other, name="Privada", type="expense", slug="privada"
    )
    assert client.get(URL, {"category_id": str(foreign.pk)}).status_code == 400
    membership.role = "limited_entry"
    membership.save(update_fields=["role"])
    assert client.get(URL).status_code == 403


def test_combined_history_filters_pagination_and_consistency(context):
    client, user, home, _ = context
    source = account(client, opening="200")
    cat = Category.objects.create(
        household=home, name="Categoría propia", slug="propia", type="expense"
    )

    def expense(amount, source_id, description):
        response = post(
            client,
            "transactions",
            payload(
                home,
                source_id,
                amount=amount,
                description=description,
                category_id=str(cat.pk),
                effective_date="2026-10-10",
            ),
        )
        assert response.status_code == 201, response.data
        return response.data

    assigned = expense("10", source, "Almuerzo")
    unassigned = expense("20", None, "Café")
    voided = expense("99", None, "Eliminar")
    corrected = client.patch(
        f"/api/v1/transactions/{assigned['id']}/",
        {"amount": "15", "expected_revision": 1},
        format="json",
        HTTP_IDEMPOTENCY_KEY=str(uuid4()),
    )
    assert corrected.status_code == 200, corrected.data
    assert (
        post(client, f"transactions/{voided['id']}/void", {"expected_revision": 1}).status_code
        == 200
    )

    financed = post(
        client,
        "card-purchases",
        {
            "description": "Bicicleta",
            "amount": "90",
            "installments_count": 3,
            "first_due_date": "2026-10-15",
            "creditor": "Tienda",
            "category_id": str(cat.pk),
            "purchase_date": "2026-10-01",
        },
    )
    assert financed.status_code == 201, financed.data
    first = financed.data["installments"][0]
    for amount in ["5", "6"]:
        paid = post(
            client,
            f"card-installments/{first['id']}/pay",
            {"account_id": source, "amount": amount, "effective_date": "2026-10-12"},
        )
        assert paid.status_code == 200, paid.data
    cat.is_active = False
    cat.save(update_fields=["is_active"])

    response = client.get(URL, {"page_size": 2, "ordering": "date"})
    assert response.status_code == 200, response.data
    result = response.data
    assert result["summary"] == {
        "count": 3,
        "expense_count": 2,
        "installment_count": 1,
        "amount": "65.00",
        "everyday_expenses": "35.00",
        "installments_due": "30.00",
        "average_everyday_expense": "17.50",
    }
    assert result["count"] == 3 and result["next"]
    second = client.get(URL, {"page_size": 2, "ordering": "date", "page": 2})
    assert second.status_code == 200, second.data
    rows = result["results"] + second.data["results"]
    assert sorted(row["amount"] for row in rows) == ["15.00", "20.00", "30.00"]
    installment = next(row for row in rows if row["type"] == "installment")
    assert installment["id"] == first["id"] and installment["payment_status"] == "partial"
    assert installment["account_id"] is None and installment["installment_number"] == 1
    assert next(row for row in rows if row["id"] == unassigned["id"])["account_id"] is None
    assert (
        result["summary"]["amount"]
        == client.get("/api/v1/reports/summary/").data["totals"]["total_expenses"]
    )

    for filters, expected in [
        ({"search": "bicic"}, ["30.00"]),
        ({"search": "propia"}, ["15.00", "20.00", "30.00"]),
        ({"unassigned": "true"}, ["20.00"]),
        ({"account_id": source}, ["15.00"]),
        ({"payment_status": "partial"}, ["30.00"]),
        ({"payment_status": "pending"}, []),
        ({"record_type": "expense", "min_amount": "16", "max_amount": "30"}, ["20.00"]),
        ({"record_type": "installment", "category_id": str(cat.pk)}, ["30.00"]),
    ]:
        response = client.get(URL, filters)
        assert response.status_code == 200, (filters, response.data)
        assert sorted(row["amount"] for row in response.data["results"]) == sorted(expected)
        assert response.data["summary"]["count"] == len(expected)
    amounts = client.get(URL, {"ordering": "-amount"}).data["results"]
    assert [row["amount"] for row in amounts] == ["30.00", "20.00", "15.00"]
    for order in ("category", "-category", "description", "-description", "-date"):
        assert client.get(URL, {"ordering": order}).status_code == 200
    final_payment = post(
        client,
        f"card-installments/{first['id']}/pay",
        {"account_id": source, "amount": "19", "effective_date": "2026-10-19"},
    )
    assert final_payment.status_code == 200, final_payment.data
    assert client.get(URL, {"payment_status": "paid"}).data["count"] == 1
    assert client.get(URL, {"payment_status": "partial"}).data["count"] == 0
    historical = client.get(URL, {"period": "custom", "start": "2026-09-01", "end": "2026-09-30"})
    assert historical.status_code == 200 and historical.data["count"] == 0
    future_due = client.get(URL, {"period": "custom", "start": "2026-10-16", "end": "2026-10-31"})
    assert future_due.status_code == 200 and future_due.data["count"] == 0
    first_page = client.get(URL, {"page_size": 1, "ordering": "date"}).data["results"]
    assert first_page == client.get(URL, {"page_size": 1, "ordering": "date"}).data["results"]

    other = Household.objects.create(name="Otro")
    HouseholdMembership.objects.create(user=user, household=other, role="owner")
    session = client.session
    session["active_household_id"] = str(other.pk)
    session.save()
    assert client.get(URL).data["count"] == 0
    assert client.get(URL, {"account_id": source}).status_code == 400
