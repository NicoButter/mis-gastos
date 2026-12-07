import csv
import io
from datetime import datetime
from decimal import Decimal
from unittest.mock import patch

import pytest
from django.utils import timezone
from openpyxl import load_workbook

from apps.categories.models import Category
from apps.households.models import Household, HouseholdMembership
from tests.test_finance import account, payload, post
from tests.test_finance import context as finance_context

context = finance_context
pytestmark = pytest.mark.django_db(transaction=True)
URL = "/api/v1/reports/export/"


@pytest.fixture(autouse=True)
def fixed_time():
    with patch(
        "apps.reports.views.timezone.localtime",
        return_value=timezone.make_aware(datetime(2026, 10, 20, 12)),
    ):
        yield


def test_empty_files_and_invalid_filters(context):
    client, _, _, membership = context
    csv_response = client.get(URL, {"file_format": "csv"})
    assert csv_response.status_code == 200
    assert csv_response.content.startswith(b"\xef\xbb\xbf")
    assert (
        len(list(csv.reader(io.StringIO(csv_response.content.decode("utf-8-sig")), delimiter=";")))
        == 1
    )
    xlsx = client.get(URL, {"file_format": "xlsx"})
    assert xlsx.status_code == 200, xlsx.data
    book = load_workbook(io.BytesIO(xlsx.content))
    assert book.sheetnames == ["Resumen", "Historial", "Categorías"]
    assert book["Historial"].max_row == 1
    assert book["Historial"].freeze_panes == "A2"
    assert book["Historial"].auto_filter.ref == "A1:J1"
    assert client.get(URL).status_code == 400
    assert client.get(URL, {"file_format": "pdf"}).status_code == 400
    assert client.get(URL, {"file_format": "csv", "unknown": "x"}).status_code == 400
    membership.role = "limited_entry"
    membership.save(update_fields=["role"])
    assert client.get(URL, {"file_format": "csv"}).status_code == 403


def test_csv_xlsx_match_filtered_history_and_protect_text(context):
    client, user, home, _ = context
    source = account(client, name="=Banco", opening="200")
    category = Category.objects.create(
        household=home, name="+Categoría", type="expense", slug="personal"
    )

    def add(description, amount, account_id):
        result = post(
            client,
            "transactions",
            payload(
                home,
                account_id,
                amount=amount,
                description=description,
                category_id=str(category.pk),
            ),
        )
        assert result.status_code == 201, result.data
        return result.data

    changed = add('=SUM(1,2);"café"\nsalto', "10.25", source)
    add("@otro", "20.75", None)
    voided = add("anulado", "100.00", None)
    assert (
        post(client, f"transactions/{voided['id']}/void", {"expected_revision": 1}).status_code
        == 200
    )
    purchase = post(
        client,
        "card-purchases",
        {
            "description": "-Bicicleta",
            "amount": "30",
            "installments_count": 1,
            "first_due_date": "2026-10-12",
            "creditor": "Tienda",
            "category_id": str(category.pk),
            "purchase_date": "2026-10-01",
        },
    )
    assert purchase.status_code == 201, purchase.data
    paid = post(
        client,
        f"card-installments/{purchase.data['installments'][0]['id']}/pay",
        {"account_id": source, "effective_date": "2026-10-15"},
    )
    assert paid.status_code == 200, paid.data
    category.is_active = False
    category.save(update_fields=["is_active"])

    query = {"category_id": str(category.pk), "ordering": "amount", "page_size": 1}
    history = client.get("/api/v1/reports/history/", query)
    assert history.status_code == 200, history.data
    assert history.data["summary"]["amount"] == "61.00"
    result = client.get(URL, {**query, "file_format": "csv"})
    assert result.status_code == 200, result.data
    rows = list(csv.reader(io.StringIO(result.content.decode("utf-8-sig")), delimiter=";"))
    assert len(rows) == 4
    assert [row[5] for row in rows[1:]] == ["10,25", "20,75", "30,00"]
    assert rows[1][1] == '\'=SUM(1,2);"café"\nsalto'
    assert rows[1][2] == "'+Categoría" and rows[1][4] == "'=Banco"
    assert rows[3][1] == "'-Bicicleta" and rows[3][8] == "Pagada"
    assert rows[3][9] == "2026-10-20"

    result = client.get(URL, {**query, "file_format": "xlsx"})
    assert result.status_code == 200, result.data
    assert "no-store" in result["Cache-Control"]
    book = load_workbook(io.BytesIO(result.content))
    sheet = book["Historial"]
    assert sheet.max_row == 4 and sheet.auto_filter.ref == "A1:J4"
    assert sheet["A2"].is_date and sheet["F2"].data_type == "n"
    assert Decimal(str(sheet["F2"].value)) == Decimal("10.25")
    assert sheet["B2"].data_type == "s" and sheet["B2"].value.startswith("'=")
    assert book["Resumen"]["B9"].value == 61
    categories = book["Categorías"]
    assert categories["A2"].value == "'+Categoría"
    assert categories["B2"].value == 61
    assert categories["D2"].value == 2 and categories["E2"].value == 1
    assert categories["C2"].value == 1

    only_unassigned = client.get(URL, {"file_format": "csv", "unassigned": "true"})
    assert (
        len(
            list(
                csv.reader(io.StringIO(only_unassigned.content.decode("utf-8-sig")), delimiter=";")
            )
        )
        == 2
    )
    with patch("apps.reports.export.MAX_EXPORT_ROWS", 2):
        limit = client.get(URL, {"file_format": "csv"})
        assert limit.status_code == 400 and "2 registros" in str(limit.data)

    other = Household.objects.create(name="Otro hogar")
    HouseholdMembership.objects.create(user=user, household=other, role="owner")
    session = client.session
    session["active_household_id"] = str(other.pk)
    session.save()
    assert client.get(URL, {"file_format": "csv", "account_id": source}).status_code == 400
    empty = client.get(URL, {"file_format": "csv"})
    assert b"cafe" not in empty.content
    assert changed["id"] not in empty.content.decode("utf-8-sig")


def test_excel_precision_guard():
    from rest_framework.exceptions import ValidationError

    from apps.reports.export import validate_excel

    totals = {
        "amount": Decimal("10000000000000.01"),
        "everyday_expenses": Decimal("10000000000000.01"),
        "installments_due": Decimal("0"),
        "average_everyday_expense": Decimal("0"),
    }
    with pytest.raises(ValidationError):
        validate_excel([], totals, {}, datetime(2026, 1, 1).date())
