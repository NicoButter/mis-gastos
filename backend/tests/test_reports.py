from datetime import date
from uuid import uuid4

import pytest
from django.db import connection

from apps.categories.models import Category
from apps.households.models import Household, HouseholdMembership
from apps.reports.services import financial_report
from tests.test_credit_cards import card, purchase
from tests.test_finance import account, payload, post
from tests.test_finance import context as finance_context

context = finance_context
pytestmark = pytest.mark.django_db(transaction=True)
REPORT = "/api/v1/reports/summary/"


@pytest.fixture(autouse=True)
def local_today(monkeypatch):
    monkeypatch.setattr("django.utils.timezone.localdate", lambda: date(2026, 10, 20))


@pytest.mark.parametrize(
    ("period", "start", "end", "months", "last_partial"),
    [
        ("current_month", "2026-10-01", "2026-10-31", 1, True),
        ("previous_month", "2026-09-01", "2026-09-30", 1, False),
        ("last_3_months", "2026-08-01", "2026-10-31", 3, True),
        ("last_6_months", "2026-05-01", "2026-10-31", 6, True),
        ("last_12_months", "2025-11-01", "2026-10-31", 12, True),
        ("current_year", "2026-01-01", "2026-10-31", 10, True),
    ],
)
def test_empty_months_and_calendar_presets(context, period, start, end, months, last_partial):
    client, *_ = context
    response = client.get(REPORT, {"period": period})
    assert response.status_code == 200, response.data
    data = response.data
    assert (data["start"], data["end"], data["as_of"]) == (start, end, "2026-10-20")
    assert len(data["monthly"]) == months
    assert data["monthly"][0]["month"] == start[:7]
    assert data["monthly"][-1]["is_partial"] == last_partial
    assert all(row["total_expenses"] == "0.00" for row in data["monthly"])
    assert all(row["margin_percent"] is None for row in data["monthly"])
    assert data["categories"] == []


def test_custom_range_partial_months_and_validation(context):
    client, *_ = context
    actual = client.get(
        REPORT, {"period": "custom", "start": "2025-12-15", "end": "2026-02-02"}
    ).data
    assert [(row["month"], row["is_partial"]) for row in actual["monthly"]] == [
        ("2025-12", True),
        ("2026-01", False),
        ("2026-02", True),
    ]
    for params in (
        {"period": "year"},
        {"period": "custom", "start": "2026-10-01"},
        {"period": "custom", "start": "2026-10-19", "end": "2026-10-18"},
        {"period": "custom", "start": "2023-01-01", "end": "2026-10-31"},
        {"period": "custom", "start": "2026-10-21", "end": "2026-10-31"},
        {"period": "custom", "start": "2026-10-01", "end": "2026-11-01"},
        {"start": "2026-10-01"},
        {"category_id": "invalid"},
    ):
        assert client.get(REPORT, params).status_code == 400


def test_financial_result_categories_and_funds_flow(
    context, django_assert_num_queries, monkeypatch
):
    client, _, home, _ = context
    cash = account(client, opening="400")
    bank = account(client, name="Banco", opening="0")
    category = Category.objects.create(
        household=home, name="Trabajo personal", slug="trabajo-personal", type="expense"
    )
    other = Category.objects.filter(household=home, type="expense").exclude(pk=category.pk).first()

    def movement(source, kind, amount, **extra):
        response = post(client, "transactions", payload(home, source, kind, amount, **extra))
        assert response.status_code == 201, response.data
        return response.data

    with monkeypatch.context() as historical:
        historical.setattr("django.utils.timezone.localdate", lambda: date(2026, 9, 4))
        response = client.patch(
            f"/api/v1/accounts/{cash}/",
            {"recurring_income_month": "2026-09", "recurring_income_amount": "250"},
            format="json",
            HTTP_IDEMPOTENCY_KEY=str(uuid4()),
        )
        assert response.status_code == 200, response.data
    receipt = movement(
        cash, "income", "90", recurring_income_month="2026-09", effective_date="2026-09-04"
    )
    assert receipt["recurring_income_month"] == "2026-09"
    movement(bank, "income", "10", effective_date="2026-09-06")
    movement(bank, "income", "900", effective_date="2026-10-21")
    entry = movement(cash, "expense", "15", effective_date="2026-09-10")
    corrected = client.patch(
        f"/api/v1/transactions/{entry['id']}/",
        {
            "amount": "25",
            "category_id": str(category.pk),
            "expected_revision": 1,
        },
        format="json",
        HTTP_IDEMPOTENCY_KEY=str(uuid4()),
    )
    assert corrected.status_code == 200, corrected.data
    movement(None, "expense", "10", effective_date="2026-09-30", category_id=str(other.pk))
    obsolete = movement(None, "expense", "42", effective_date="2026-09-30")
    assert (
        post(client, f"transactions/{obsolete['id']}/void", {"expected_revision": 1}).status_code
        == 200
    )
    transfer = post(
        client,
        "transfers",
        {
            "account_id": cash,
            "destination_id": bank,
            "type": "transfer",
            "amount": "50",
            "effective_date": "2026-09-11",
        },
    )
    assert transfer.status_code == 201, transfer.data

    financed = post(
        client,
        "card-purchases",
        {
            "description": "Compra financiada",
            "amount": "90",
            "installments_count": 3,
            "first_due_date": "2026-09-25",
            "creditor": "Comercio",
            "category_id": str(category.pk),
            "purchase_date": "2026-09-03",
        },
    )
    assert financed.status_code == 201, financed.data
    for amount in ("5", "6"):
        first_id = financed.data["installments"][0]["id"]
        response = post(
            client,
            f"card-installments/{first_id}/pay",
            {"account_id": bank, "amount": amount, "effective_date": "2026-09-15"},
        )
        assert response.status_code == 200, response.data
    category.is_active = False
    category.save(update_fields=["is_active"])

    params = {"period": "last_3_months"}
    response = client.get(REPORT, params)
    assert response.status_code == 200, response.data
    data = response.data
    assert data["totals"] == {
        "effective_income": "100.00",
        "everyday_expenses": "35.00",
        "installments_due": "60.00",
        "total_expenses": "95.00",
        "result": "5.00",
        "margin_percent": "5.00",
        "expense_count": 2,
        "average_everyday_expense": "17.50",
    }
    assert data["funds_flow"] == {
        "effective_income": "100.00",
        "everyday_expenses": "35.00",
        "installment_payments": "11.00",
        "opening_balances": "400.00",
        "net": "454.00",
    }
    september = data["monthly"][1]
    dashboard = client.get("/api/v1/dashboard/summary/", {"month": "2026-09"}).data
    assert september["effective_income"] == dashboard["income"]
    assert september["total_expenses"] == dashboard["expense"]
    assert september["result"] == dashboard["net"]
    assert data["funds_flow"]["net"] == dashboard["general_available"]
    assert data["monthly"][2]["installments_due"] == "30.00"
    assert data["monthly"][2]["margin_percent"] is None
    top = data["categories"][0]
    assert (top["category_id"], top["name"], top["amount"], top["count"], top["average"]) == (
        str(category.pk),
        category.name,
        "85.00",
        3,
        "28.33",
    )
    assert top["percent_of_expenses"] == "89.47"
    assert [row["amount"] for row in top["monthly"]] == ["0.00", "55.00", "30.00"]

    filtered = client.get(REPORT, {**params, "category_id": [str(category.pk)]}).data
    assert filtered["totals"]["total_expenses"] == "85.00"
    assert filtered["totals"]["effective_income"] == "100.00"
    assert filtered["funds_flow"]["installment_payments"] == "11.00"
    all_categories = [str(category.pk), str(other.pk)]
    assert client.get(REPORT, {**params, "category_id": all_categories}).data == data
    filtered_other = client.get(REPORT, {**params, "category_id": [str(other.pk)]}).data
    assert filtered_other["funds_flow"]["installment_payments"] == "0.00"

    with django_assert_num_queries(3, connection=connection):
        financial_report(home.pk, {"period": "last_12_months"}, date(2026, 10, 20))


def test_card_prepayment_counts_on_payment_date_when_filtered(context):
    client, _, home, _ = context
    source = account(client, opening="200")
    financed = purchase(client, home, card(client))
    assert financed.status_code == 201, financed.data
    first = financed.data["installments"][0]
    assert first["due_date"] == "2026-02-10"
    paid = post(
        client,
        f"card-installments/{first['id']}/pay",
        {"account_id": source, "effective_date": "2026-01-27"},
    )
    assert paid.status_code == 200, paid.data
    filters = {"period": "custom", "category_id": financed.data["category_id"]}

    january = client.get(REPORT, {**filters, "start": "2026-01-27", "end": "2026-01-27"})
    assert january.status_code == 200, january.data
    assert january.data["funds_flow"]["installment_payments"] == first["amount"]
    assert january.data["totals"]["total_expenses"] == "0.00"
    february = client.get(REPORT, {**filters, "start": "2026-02-01", "end": "2026-02-28"})
    assert february.status_code == 200, february.data
    assert february.data["funds_flow"]["installment_payments"] == "0.00"
    assert february.data["totals"]["installments_due"] == first["amount"]


def test_report_household_and_role_permissions(context):
    client, user, home, membership = context
    response = post(client, "transactions", payload(home, None))
    assert response.status_code == 201
    category_id = response.data["category_id"]
    other = Household.objects.create(name="Otro hogar")
    session = client.session
    session["active_household_id"] = str(other.pk)
    session.save()
    assert client.get(REPORT).status_code == 404

    HouseholdMembership.objects.create(user=user, household=other, role="member")
    assert client.get(REPORT).data["totals"]["expense_count"] == 0
    assert client.get(REPORT, {"category_id": category_id}).status_code == 400
    assert client.get(REPORT, HTTP_X_HOUSEHOLD_ID=str(home.pk)).status_code == 409

    session["active_household_id"] = str(home.pk)
    session.save()
    membership.role = "limited_entry"
    membership.save(update_fields=["role"])
    assert client.get(REPORT).status_code == 403
