import csv
import io
import json
from collections import defaultdict
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from rest_framework.exceptions import ValidationError

from .history import history_results
from .services import rounded_ratio

MAX_EXPORT_ROWS = 10000
EXCEL_MONEY_LIMIT = Decimal("10000000000000")
EXCEL_MIN_DATE = date(1900, 3, 1)
HEADERS = [
    "Fecha",
    "Concepto",
    "Categoría",
    "Tipo de registro",
    "Cuenta",
    "Importe",
    "Número de cuota",
    "Cantidad total de cuotas",
    "Estado de pago",
    "Fecha de referencia del estado",
]
STATUS = {"pending": "Pendiente", "partial": "Parcial", "paid": "Pagada"}
MONEY_FORMAT = "#,##0.00;[Red]-#,##0.00"
HEADER_FILL = PatternFill("solid", fgColor="115E59")
HEADER_FONT = Font(bold=True, color="FFFFFF")


def safe_text(value):
    text = str(value or "")
    if text.lstrip(" \t\r\n").startswith(("=", "+", "-", "@")) or text.startswith(
        ("\t", "\r", "\n")
    ):
        return "'" + text
    return text


def export_rows(expenses, due, ordering):
    rows = list(history_results(expenses, due, ordering)[: MAX_EXPORT_ROWS + 1])
    if len(rows) > MAX_EXPORT_ROWS:
        raise ValidationError({"limit": f"Máximo {MAX_EXPORT_ROWS} registros. Acotá los filtros."})
    return rows


def row_values(row, today):
    is_installment = row["row_type"] == "installment"
    return [
        row["row_date"],
        safe_text(row["row_description"]),
        safe_text(row["row_category_name"] or "Sin categoría"),
        "Cuota" if is_installment else "Gasto cotidiano",
        "" if is_installment else safe_text(row["row_account_name"] or "Sin asignar"),
        row["amount"],
        row["row_number"],
        row["row_count"],
        STATUS.get(row["row_payment_status"], "") if is_installment else "",
        today if is_installment else None,
    ]


def totals_and_categories(rows):
    totals = {
        "count": len(rows),
        "expense_count": 0,
        "everyday_expenses": Decimal("0"),
        "installments_due": Decimal("0"),
    }
    categories = defaultdict(
        lambda: {"amount": Decimal("0"), "expense_count": 0, "installment_count": 0}
    )
    for row in rows:
        is_expense = row["row_type"] == "expense"
        bucket = "everyday_expenses" if is_expense else "installments_due"
        totals[bucket] += row["amount"]
        totals["expense_count"] += int(is_expense)
        category = categories[(row["row_category_id"], row["row_category_name"])]
        category["amount"] += row["amount"]
        category["expense_count" if is_expense else "installment_count"] += 1
    totals["amount"] = totals["everyday_expenses"] + totals["installments_due"]
    totals["average_everyday_expense"] = rounded_ratio(
        totals["everyday_expenses"], totals["expense_count"], zero=Decimal("0")
    )
    return totals, categories


def csv_file(rows, today):
    output = io.StringIO(newline="")
    writer = csv.writer(output, delimiter=";", lineterminator="\r\n")
    writer.writerow(HEADERS)
    for row in rows:
        values = row_values(row, today)
        values[0] = values[0].isoformat()
        values[5] = format(values[5], ".2f").replace(".", ",")
        values[9] = values[9].isoformat() if values[9] else ""
        writer.writerow(values)
    return b"\xef\xbb\xbf" + output.getvalue().encode("utf-8")


def header(sheet):
    for cell in sheet[1]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(vertical="center")
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    sheet.row_dimensions[1].height = 24


def validate_excel(rows, totals, categories, start):
    amounts = [row["amount"] for row in rows]
    amounts.extend(
        totals[key]
        for key in ("amount", "everyday_expenses", "installments_due", "average_everyday_expense")
    )
    amounts.extend(item["amount"] for item in categories.values())
    if any(abs(amount) >= EXCEL_MONEY_LIMIT for amount in amounts):
        raise ValidationError(
            {"xlsx": "Importe fuera de la precisión de Excel. Usá CSV o acotá los filtros."}
        )
    if start < EXCEL_MIN_DATE or any(row["row_date"] < EXCEL_MIN_DATE for row in rows):
        raise ValidationError(
            {"xlsx": "Excel admite fechas a partir del 01/03/1900 para esta exportación. Usá CSV."}
        )


def xlsx_file(rows, household_name, filters, start, end, generated_at):
    today = generated_at.date()
    totals, categories = totals_and_categories(rows)
    validate_excel(rows, totals, categories, start)
    workbook = Workbook()
    summary = workbook.active
    summary.title = "Resumen"
    summary.append(["Reporte", "Valor"])
    details = [
        ("Hogar", safe_text(household_name)),
        ("Inicio del período", start),
        ("Fin del período", end),
        ("Generado", generated_at),
        ("Moneda", "ARS"),
        (
            "Filtros aplicados",
            safe_text(json.dumps(filters, ensure_ascii=False, default=str, sort_keys=True)),
        ),
        ("Cantidad de registros", totals["count"]),
        ("Importe total", totals["amount"]),
        ("Gastos cotidianos", totals["everyday_expenses"]),
        ("Cuotas", totals["installments_due"]),
        ("Promedio por gasto cotidiano", totals["average_everyday_expense"]),
    ]
    for label, value in details:
        summary.append([label, value])
    for index in (3, 4):
        summary.cell(index, 2).number_format = "dd/mm/yyyy"
    summary["B5"].number_format = "dd/mm/yyyy hh:mm"
    for index in (9, 10, 11, 12):
        summary.cell(index, 2).number_format = MONEY_FORMAT
    summary.column_dimensions["A"].width = 31
    summary.column_dimensions["B"].width = 70
    header(summary)

    history = workbook.create_sheet("Historial")
    history.append(HEADERS)
    for row in rows:
        history.append(row_values(row, today))
        line = history.max_row
        history.cell(line, 1).number_format = "dd/mm/yyyy"
        history.cell(line, 6).number_format = MONEY_FORMAT
        history.cell(line, 10).number_format = "dd/mm/yyyy"
    for index, width in enumerate([15, 42, 27, 20, 25, 18, 17, 23, 18, 29], 1):
        history.column_dimensions[get_column_letter(index)].width = width
    header(history)

    distribution = workbook.create_sheet("Categorías")
    distribution.append(
        ["Categoría", "Importe total", "Participación", "Gastos cotidianos", "Cuotas"]
    )
    for (_, name), item in sorted(
        categories.items(), key=lambda entry: (-entry[1]["amount"], entry[0][1] or "")
    ):
        share = (
            (item["amount"] / totals["amount"]).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
            if totals["amount"]
            else Decimal("0")
        )
        distribution.append(
            [
                safe_text(name or "Sin categoría"),
                item["amount"],
                share,
                item["expense_count"],
                item["installment_count"],
            ]
        )
        line = distribution.max_row
        distribution.cell(line, 2).number_format = MONEY_FORMAT
        distribution.cell(line, 3).number_format = "0.00%"
    for index, width in enumerate([32, 20, 20, 23, 15], 1):
        distribution.column_dimensions[get_column_letter(index)].width = width
    header(distribution)
    output = io.BytesIO()
    workbook.save(output)
    workbook.close()
    return output.getvalue()
