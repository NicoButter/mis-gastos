from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest

from apps.categories.models import Category
from apps.households.models import Household, HouseholdMembership
from tests.test_finance import account, payload, post
from tests.test_finance import context as finance_context

context = finance_context
pytestmark = pytest.mark.django_db(transaction=True)
URL = "/api/v1/reports/savings/"


@pytest.fixture(autouse=True)
def local_today(monkeypatch):
    monkeypatch.setattr("django.utils.timezone.localdate", lambda: date(2026, 10, 20))


@pytest.mark.parametrize(
    "period,months", [("last_3_months", 3), ("last_6_months", 6), ("last_12_months", 12)]
)
def test_empty_periods_and_partial_average(context, period, months):
    client, *_ = context
    response = client.get(URL, {"period": period})
    assert response.status_code == 200, response.data
    result = response.data
    assert len(result["monthly"]) == months
    assert result["totals"]["neutral_months"] == months
    assert result["totals"]["partial_months"] == 1
    assert result["totals"]["complete_months"] == months - 1
    assert result["totals"]["average_monthly_savings"] == "0.00"
    assert result["totals"]["savings_rate_percent"] is None
    assert result["current_funds"]["spendable"] == "0.00"
    assert all(month["effective_savings"] == "0.00" for month in result["monthly"])


def test_savings_flow_funds_payments_and_adjustments(context):
    client, _, home, _ = context
    source = account(client, opening="200")
    target = account(client, name="Banco", opening="0")

    def add(kind, amount, effective_date, account_id=source):
        response = post(
            client,
            "transactions",
            payload(home, account_id, kind, amount, effective_date=effective_date),
        )
        assert response.status_code == 201, response.data
        return response.data

    add("income", "100", "2026-08-01")
    add("expense", "20", "2026-08-05", None)
    add("income", "80", "2026-09-01")
    expense = add("expense", "30", "2026-09-02")
    assert (
        client.patch(
            f"/api/v1/transactions/{expense['id']}/",
            {"amount": "40", "expected_revision": 1},
            format="json",
            HTTP_IDEMPOTENCY_KEY=str(uuid4()),
        ).status_code
        == 200
    )
    cancelled = add("expense", "90", "2026-09-03", None)
    assert (
        post(client, f"transactions/{cancelled['id']}/void", {"expected_revision": 1}).status_code
        == 200
    )
    transfer = post(
        client,
        "transfers",
        {
            "type": "transfer",
            "account_id": source,
            "destination_id": target,
            "amount": "40",
            "effective_date": "2026-09-09",
        },
    )
    assert transfer.status_code == 201, transfer.data
    purchase = post(
        client,
        "card-purchases",
        {
            "description": "Compra",
            "amount": "120",
            "installments_count": 3,
            "first_due_date": "2026-09-30",
            "creditor": "Tienda",
            "category_id": str(Category.objects.filter(household=home, type="expense").first().pk),
            "purchase_date": "2026-08-01",
        },
    )
    assert purchase.status_code == 201, purchase.data
    installment = purchase.data["installments"][1]
    for amount in ["10", "5"]:
        result = post(
            client,
            f"card-installments/{installment['id']}/pay",
            {"account_id": source, "amount": amount, "effective_date": "2026-09-15"},
        )
        assert result.status_code == 200, result.data
    add("expense", "50", "2026-10-05", None)
    add("income", "400", "2026-10-21")
    params = {"period": "last_3_months"}
    result = client.get(URL, params)
    assert result.status_code == 200, result.data
    data = result.data
    august, september, october = data["monthly"]
    assert (
        august["effective_savings"],
        september["effective_savings"],
        october["effective_savings"],
    ) == ("80.00", "25.00", "-50.00")
    assert (
        august["cumulative_savings"],
        september["cumulative_savings"],
        october["cumulative_savings"],
    ) == ("80.00", "105.00", "55.00")
    assert september["installment_payments"] == "15.00"
    assert september["financial_result"] == "0.00"
    assert data["totals"]["financial_result"] == "-10.00"
    assert data["totals"]["effective_savings"] == "55.00"
    assert data["totals"]["average_monthly_savings"] == "52.50"
    assert (
        data["totals"]["positive_months"],
        data["totals"]["negative_months"],
        data["totals"]["neutral_months"],
    ) == (2, 1, 0)
    assert data["comparison"]["previous_month"] == "2026-08"
    assert data["comparison"]["current_month"] == "2026-09"
    assert data["comparison"]["effective_savings"] == {"difference": "-55.00", "percent": "-68.75"}
    assert data["comparison"]["savings_rate_difference_pp"] == "-48.75"
    funds = data["current_funds"]
    dashboard = client.get("/api/v1/dashboard/summary/").data
    assert funds["accumulated_funds"] == dashboard["general_available"]
    assert funds["spendable"] == dashboard["spendable"]
    report = client.get("/api/v1/reports/summary/", params).data
    flow = report["funds_flow"]
    assert Decimal(data["totals"]["effective_savings"]) == (
        Decimal(flow["effective_income"])
        - Decimal(flow["everyday_expenses"])
        - Decimal(flow["installment_payments"])
    )


def test_comparison_edge_cases_and_isolation(context):
    client, user, home, membership = context
    source = account(client)
    for kind, amount, day in [("expense", "10", "2026-08-02"), ("income", "20", "2026-09-02")]:
        response = post(
            client, "transactions", payload(home, source, kind, amount, effective_date=day)
        )
        assert response.status_code == 201, response.data
    result = client.get(URL, {"period": "last_3_months"}).data
    comparison = result["comparison"]
    assert comparison["effective_income"] == {"difference": "20.00", "percent": None}
    assert comparison["effective_savings"] == {"difference": "30.00", "percent": None}
    assert comparison["savings_rate_difference_pp"] is None
    single = client.get(URL, {"period": "custom", "start": "2026-09-03", "end": "2026-09-05"}).data
    assert single["totals"]["average_monthly_savings"] is None and single["comparison"] is None
    assert client.get(URL, {"category_id": str(uuid4())}).status_code == 400
    assert client.get(URL, {"unknown": "1"}).status_code == 400
    other = Household.objects.create(name="Otro")
    HouseholdMembership.objects.create(user=user, household=other, role="owner")
    session = client.session
    session["active_household_id"] = str(other.pk)
    session.save()
    assert client.get(URL).data["totals"]["effective_savings"] == "0.00"
    session["active_household_id"] = str(home.pk)
    session.save()
    membership.role = "limited_entry"
    membership.save(update_fields=["role"])
    assert client.get(URL).status_code == 403


def test_multiple_installments_with_same_due_date(context):
    client, _, home, _ = context
    category = Category.objects.filter(household=home, type="expense").first()
    for description in ["Una", "Dos"]:
        response = post(
            client,
            "card-purchases",
            {
                "description": description,
                "amount": "40",
                "installments_count": 1,
                "first_due_date": "2026-10-25",
                "creditor": "Tienda",
                "category_id": str(category.pk),
                "purchase_date": "2026-10-01",
            },
        )
        assert response.status_code == 201, response.data
    savings = client.get(URL).data
    assert savings["current_funds"]["pending_current_month"] == "80.00"
    assert savings["totals"]["effective_savings"] == "0.00"
    assert savings["totals"]["financial_result"] == "-80.00"
