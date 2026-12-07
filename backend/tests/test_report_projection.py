from datetime import date
from uuid import uuid4

import pytest

from apps.categories.models import Category
from apps.households.models import Household, HouseholdMembership
from tests.test_finance import account, payload, post
from tests.test_finance import context as finance_context

context = finance_context
pytestmark = pytest.mark.django_db(transaction=True)
URL = "/api/v1/reports/projection/"


@pytest.fixture(autouse=True)
def today(monkeypatch):
    monkeypatch.setattr("django.utils.timezone.localdate", lambda: date(2026, 10, 20))


@pytest.mark.parametrize("horizon", [3, 6, 12])
def test_empty_household_and_horizon(context, horizon):
    client, *_ = context
    response = client.get(URL, {"horizon": horizon})
    assert response.status_code == 200, response.data
    data = response.data
    assert data["as_of"] == "2026-10-20"
    assert data["start"] == "2026-11-01"
    assert data["monthly"][2]["month"] == "2027-01"
    assert len(data["monthly"]) == horizon
    assert data["totals"]["projected_income"] == "0.00"
    assert data["totals"]["highest_commitment_month"] is None
    assert data["totals"]["last_pending_due_date"] is None
    assert all(row["commitment_percent"] is None for row in data["monthly"])


def test_future_rates_reconciled_income_and_pending_installments(
    context, django_assert_num_queries
):
    client, _, home, _ = context
    source = account(client, opening="200")
    unconfigured = account(client, name="Otra", opening="0")

    def rate(month, amount):
        result = client.patch(
            f"/api/v1/accounts/{source}/",
            {"recurring_income_month": month, "recurring_income_amount": amount},
            format="json",
            HTTP_IDEMPOTENCY_KEY=str(uuid4()),
        )
        assert result.status_code == 200, result.data

    rate("2026-10", "100")
    rate("2026-12", "150")
    rate("2027-01", "0")
    income = post(
        client,
        "transactions",
        payload(
            home,
            source,
            "income",
            "15",
            effective_date="2026-10-18",
            recurring_income_month="2026-11",
        ),
    )
    assert income.status_code == 201, income.data
    category = Category.objects.filter(household=home, type="expense").first()
    purchase = post(
        client,
        "card-purchases",
        {
            "description": "Bicicleta",
            "amount": "240",
            "installments_count": 6,
            "first_due_date": "2026-09-30",
            "creditor": "Comercio",
            "category_id": str(category.pk),
            "purchase_date": "2026-09-01",
        },
    )
    assert purchase.status_code == 201, purchase.data
    rows = purchase.data["installments"]
    for installment, amount in [(rows[2], "10"), (rows[3], "40")]:
        response = post(
            client,
            f"card-installments/{installment['id']}/pay",
            {
                "account_id": source,
                "amount": amount,
                "effective_date": "2026-10-19",
            },
        )
        assert response.status_code == 200, response.data

    from apps.reports.projection import projection_report

    with django_assert_num_queries(6):
        projection_report(home.pk, date(2026, 10, 20), 12)

    response = client.get(URL, {"horizon": 3})
    assert response.status_code == 200, response.data
    result = response.data
    nov, dec, jan = result["monthly"]
    assert (nov["projected_income"], dec["projected_income"], jan["projected_income"]) == (
        "85.00",
        "150.00",
        "0.00",
    )
    assert nov["income_sources"][0]["reconciled_amount"] == "15.00"
    assert nov["income_sources"][0]["configured_amount"] == "100.00"
    assert jan["income_sources"][0]["configured_amount"] == "0.00"
    assert nov["income_sources"][1]["account_id"] == unconfigured
    assert nov["income_sources"][1]["configured"] is False
    assert nov["income_sources"][1]["projected_income"] is None
    assert [month["pending_installments"] for month in result["monthly"]] == [
        "30.00",
        "0.00",
        "40.00",
    ]
    assert nov["installment_count"] == 1 and nov["purchase_count"] == 1
    assert jan["commitment_percent"] is None and jan["exceeds_income"] is True
    assert result["totals"]["projected_income"] == "235.00"
    assert result["totals"]["horizon_pending_installments"] == "70.00"
    assert result["totals"]["all_pending_installments"] == "190.00"
    assert result["totals"]["pending_beyond_horizon"] is True
    assert result["totals"]["highest_commitment_month"] == "2027-01"
    assert result["totals"]["last_pending_due_date"] == "2027-02-28"
    detail = result["purchases"][0]
    assert (detail["pending_total"], detail["pending_installments"], detail["next_due_amount"]) == (
        "190.00",
        5,
        "40.00",
    )
    assert detail["next_due_date"] == "2026-09-30"
    dashboard = client.get("/api/v1/dashboard/summary/").data
    assert result["current_funds"]["accumulated_funds"] == dashboard["general_available"]
    assert result["current_funds"]["pending_current_month"] == "40.00"
    assert result["current_funds"]["pending_overdue"] == "40.00"
    assert result["current_funds"]["spendable"] == dashboard["spendable"]

    final = post(
        client,
        "transactions",
        payload(
            home,
            source,
            "income",
            "5",
            effective_date="2026-10-18",
            recurring_income_month="2026-11",
            recurring_income_final=True,
        ),
    )
    assert final.status_code == 201, final.data
    settled = client.get(URL, {"horizon": 3}).data["monthly"][0]
    assert settled["projected_income"] == "0.00"
    assert settled["income_sources"][0]["is_settled"] is True
    assert (
        post(client, f"transactions/{final.data['id']}/void", {"expected_revision": 1}).status_code
        == 200
    )
    assert client.get(URL, {"horizon": 3}).data["monthly"][0]["projected_income"] == "85.00"


def test_validation_isolation_and_account_archival(context):
    client, user, home, membership = context
    source = account(client)
    assert client.get(URL).data["horizon_months"] == 12
    assert client.get(URL, {"horizon": 4}).status_code == 400
    assert client.get(URL, {"horizon": 3, "extra": "x"}).status_code == 400
    assert client.get(URL, {"horizon": [3, 6]}).status_code == 400
    result = client.patch(
        f"/api/v1/accounts/{source}/",
        {"is_active": False},
        format="json",
        HTTP_IDEMPOTENCY_KEY=str(uuid4()),
    )
    assert result.status_code == 200, result.data
    assert client.get(URL).data["monthly"][0]["income_sources"] == []
    other = Household.objects.create(name="Otro")
    HouseholdMembership.objects.create(user=user, household=other, role="owner")
    session = client.session
    session["active_household_id"] = str(other.pk)
    session.save()
    assert client.get(URL).data["totals"]["pending_purchase_count"] == 0
    session["active_household_id"] = str(home.pk)
    session.save()
    membership.role = "limited_entry"
    membership.save(update_fields=["role"])
    assert client.get(URL).status_code == 403
