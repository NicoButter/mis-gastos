from collections import Counter, defaultdict
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal

from django.db.models import Count, F, Q, Sum
from django.db.models.functions import TruncMonth
from rest_framework.exceptions import ValidationError

from apps.categories.models import Category
from apps.credit_cards.models import CardInstallment
from apps.credit_cards.services import month_day
from apps.transactions.services import monthly_period, operations

MONTH_COUNTS = {"last_3_months": 3, "last_6_months": 6, "last_12_months": 12}
ZERO = Decimal("0.00")
CENT = Decimal("0.01")


def report_dates(filters, today):
    period = filters["period"]
    _, first, next_month = monthly_period(today.strftime("%Y-%m"))
    if period == "custom":
        if filters["start"] > today or filters["end"] >= next_month:
            raise ValidationError(
                {"end": "El rango debe comenzar hasta hoy y terminar como máximo este mes."}
            )
        return filters["start"], filters["end"]
    if period == "previous_month":
        return month_day(first.year, first.month, 1, -1), first - timedelta(days=1)

    start = month_day(first.year, first.month, 1, 1 - MONTH_COUNTS.get(period, 1))
    if period == "current_year":
        start = today.replace(month=1, day=1)
    return start, next_month - timedelta(days=1)


def rounded_ratio(amount, denominator, *, zero=None, factor=1):
    if not denominator:
        return zero
    return (amount * factor / denominator).quantize(CENT, rounding=ROUND_HALF_UP)


def financial_totals(activity):
    income = activity["income"]
    everyday = activity["expense"]
    installments = activity["installments"]
    expenses = everyday + installments
    result = income - expenses
    count = activity["expense_count"]
    return {
        "effective_income": income,
        "everyday_expenses": everyday,
        "installments_due": installments,
        "total_expenses": expenses,
        "result": result,
        "margin_percent": rounded_ratio(result, income, factor=100),
        "expense_count": count,
        "average_everyday_expense": rounded_ratio(everyday, count, zero=ZERO),
    }


def financial_report(household_id, filters, today, *, include_activity=False):
    start, end = report_dates(filters, today)
    category_ids = set(filters.get("category_id", ()))
    if category_ids and Category.objects.filter(
        household_id=household_id, type="expense", id__in=category_ids
    ).count() != len(category_ids):
        raise ValidationError({"category_id": "Elegí categorías de gasto del hogar activo."})

    activity = {}
    partial = {}
    month = start.replace(day=1)
    while month <= end:
        last_day = month_day(month.year, month.month, 1, 1) - timedelta(days=1)
        activity[month] = Counter()
        partial[month] = month < start or last_day > end or last_day >= today
        if last_day >= end:
            break
        month = last_day + timedelta(days=1)

    posted = operations(household_id).filter(
        status="posted", effective_date__range=(start, min(end, today))
    )
    funds = posted.filter(type__in=("income", "opening", "card_payment"))
    expenses = posted.filter(type="expense")
    installments = CardInstallment.objects.filter(
        household_id=household_id,
        due_date__range=(start, end),
    )
    if category_ids:
        expenses = expenses.filter(category_id__in=category_ids)
        installments = installments.filter(purchase__category_id__in=category_ids)
        funds = funds.filter(
            Q(type__in=("income", "opening"))
            | Q(card_installment__purchase__category_id__in=category_ids)
            | Q(installment_payment__installment__purchase__category_id__in=category_ids)
        )

    for row in (
        funds.order_by()
        .values("type", month=TruncMonth("effective_date"))
        .annotate(total=Sum("amount"))
    ):
        activity[row["month"]][row["type"]] += row["total"]

    categories = defaultdict(lambda: defaultdict(Counter))
    expense_sources = (
        (expenses, "effective_date", "category", "expense"),
        (installments, "due_date", "purchase__category", "installments"),
    )
    for queryset, date_field, category_field, kind in expense_sources:
        for row in (
            queryset.order_by()
            .values(
                month=TruncMonth(date_field),
                report_category=F(f"{category_field}_id"),
                name=F(f"{category_field}__name"),
            )
            .annotate(total=Sum("amount"), count=Count("pk"))
        ):
            month = row["month"]
            activity[month][kind] += row["total"]
            if kind == "expense":
                activity[month]["expense_count"] += row["count"]
            category = categories[(row["report_category"], row["name"])][month]
            category["amount"] += row["total"]
            category["count"] += row["count"]

    combined = Counter()
    for entry in activity.values():
        combined.update(entry)
    totals = financial_totals(combined)
    report = {
        "period": filters["period"],
        "start": start,
        "end": end,
        "as_of": today,
        "currency": "ARS",
        "totals": totals,
        "monthly": [
            {
                "month": month.isoformat()[:7],
                "is_partial": partial[month],
                **financial_totals(entry),
            }
            for month, entry in activity.items()
        ],
        "categories": category_totals(categories, activity, totals["total_expenses"]),
        "funds_flow": {
            "effective_income": combined["income"],
            "everyday_expenses": combined["expense"],
            "installment_payments": combined["card_payment"],
            "opening_balances": combined["opening"],
            "net": combined["income"]
            + combined["opening"]
            - combined["expense"]
            - combined["card_payment"],
        },
    }
    if include_activity:
        report["_activity"] = activity
    return report


def category_totals(categories, months, expenses):
    rows = []
    for (category_id, name), activity in categories.items():
        total = sum((entry["amount"] for entry in activity.values()), ZERO)
        count = sum(entry["count"] for entry in activity.values())
        monthly = []
        for month in months:
            entry = activity.get(month, Counter())
            monthly.append(
                {
                    "month": month.isoformat()[:7],
                    "amount": entry["amount"],
                    "count": entry["count"],
                    "average": rounded_ratio(entry["amount"], entry["count"], zero=ZERO),
                }
            )
        rows.append(
            {
                "category_id": category_id,
                "name": name if category_id is not None else "Sin categoría",
                "amount": total,
                "percent_of_expenses": rounded_ratio(total, expenses, factor=100),
                "count": count,
                "average": rounded_ratio(total, count),
                "monthly": monthly,
            }
        )
    return sorted(rows, key=lambda row: (-row["amount"], row["name"], str(row["category_id"])))
