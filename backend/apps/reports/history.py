from decimal import Decimal

from django.db.models import (
    Case,
    CharField,
    Count,
    F,
    IntegerField,
    Q,
    Sum,
    UUIDField,
    Value,
    When,
)
from rest_framework.exceptions import ValidationError

from apps.categories.models import Category
from apps.credit_cards.services import installments
from apps.transactions.services import operations
from apps.wallets.models import FinancialAccount

from .services import ZERO, report_dates, rounded_ratio

ROW_FIELDS = (
    "record_id",
    "row_date",
    "row_description",
    "row_category_id",
    "row_category_name",
    "row_account_id",
    "row_account_name",
    "row_type",
    "amount",
    "row_number",
    "row_count",
    "row_payment_status",
)
ORDER_FIELDS = {
    "date": "row_date",
    "amount": "amount",
    "category": "row_category_name",
    "description": "row_description",
}


def history_querysets(household_id, filters, today):
    start, end = report_dates(filters, today)
    categories = set(filters.get("category_id", ()))
    if categories and Category.objects.filter(
        household_id=household_id, type="expense", id__in=categories
    ).count() != len(categories):
        raise ValidationError({"category_id": "Elegí categorías de gasto del hogar activo."})
    account_id = filters.get("account_id")
    if (
        account_id
        and not FinancialAccount.objects.filter(household_id=household_id, pk=account_id).exists()
    ):
        raise ValidationError({"account_id": "Elegí una cuenta del hogar activo."})

    expenses = operations(household_id).filter(
        type="expense", status="posted", effective_date__range=(start, min(end, today))
    )
    due = (
        installments(household_id, as_of=today)
        .select_related(None)
        .prefetch_related(None)
        .filter(due_date__range=(start, end))
        .annotate(
            report_payment_status=Case(
                When(pending_amount__lte=0, then=Value("paid")),
                When(paid_amount__gt=0, then=Value("partial")),
                default=Value("pending"),
                output_field=CharField(),
            )
        )
    )
    if categories:
        expenses = expenses.filter(category_id__in=categories)
        due = due.filter(purchase__category_id__in=categories)
    if filters.get("search"):
        search = filters["search"]
        expenses = expenses.filter(
            Q(description__icontains=search) | Q(category__name__icontains=search)
        )
        due = due.filter(
            Q(purchase__description__icontains=search)
            | Q(purchase__category__name__icontains=search)
        )
    if account_id:
        expenses = expenses.filter(account_id=account_id)
        due = due.none()
    if filters["unassigned"]:
        expenses = expenses.filter(account__isnull=True)
        due = due.none()
    if filters.get("record_type") == "expense":
        due = due.none()
    if filters.get("record_type") == "installment":
        expenses = expenses.none()
    if filters.get("payment_status"):
        expenses = expenses.none()
        due = due.filter(report_payment_status=filters["payment_status"])
    for param, lookup in (("min_amount", "amount__gte"), ("max_amount", "amount__lte")):
        if param in filters:
            expenses = expenses.filter(**{lookup: filters[param]})
            due = due.filter(**{lookup: filters[param]})
    return start, end, expenses, due


def history_results(expenses, due, ordering):
    expense_rows = (
        expenses.order_by()
        .annotate(
            record_id=F("id"),
            row_date=F("effective_date"),
            row_description=F("description"),
            row_category_id=F("category_id"),
            row_category_name=F("category__name"),
            row_account_id=F("account_id"),
            row_account_name=F("account__name"),
            row_type=Value("expense", output_field=CharField()),
            row_number=Value(None, output_field=IntegerField()),
            row_count=Value(None, output_field=IntegerField()),
            row_payment_status=Value(None, output_field=CharField()),
        )
        .values(*ROW_FIELDS)
    )
    installment_rows = (
        due.order_by()
        .annotate(
            record_id=F("id"),
            row_date=F("due_date"),
            row_description=F("purchase__description"),
            row_category_id=F("purchase__category_id"),
            row_category_name=F("purchase__category__name"),
            row_account_id=Value(None, output_field=UUIDField()),
            row_account_name=Value(None, output_field=CharField()),
            row_type=Value("installment", output_field=CharField()),
            row_number=F("number"),
            row_count=F("purchase__installments_count"),
            row_payment_status=F("report_payment_status"),
        )
        .values(*ROW_FIELDS)
    )
    field = ORDER_FIELDS[ordering.lstrip("-")]
    prefix = "-" if ordering.startswith("-") else ""
    return expense_rows.union(installment_rows, all=True).order_by(
        prefix + field, "row_type", "record_id"
    )


def history_totals(expenses, due):
    expense = expenses.aggregate(count=Count("pk"), total=Sum("amount"))
    installment = due.aggregate(count=Count("pk"), total=Sum("amount"))
    everyday = expense["total"] or ZERO
    scheduled = installment["total"] or ZERO
    return {
        "count": expense["count"] + installment["count"],
        "expense_count": expense["count"],
        "installment_count": installment["count"],
        "amount": everyday + scheduled,
        "everyday_expenses": everyday,
        "installments_due": scheduled,
        "average_everyday_expense": rounded_ratio(everyday, expense["count"], zero=Decimal("0")),
    }
