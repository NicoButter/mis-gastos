from collections import defaultdict
from datetime import timedelta

from django.db.models import Count, F, OuterRef, Q, Subquery, Sum

from apps.credit_cards.services import installments, month_day
from apps.transactions.models import LedgerEntry
from apps.wallets.models import AccountIncomeRate, FinancialAccount

from .savings import current_funds
from .services import ZERO, rounded_ratio


def projection_report(household_id, today, horizon):
    current = today.replace(day=1)
    start = month_day(current.year, current.month, 1, 1)
    end_exclusive = month_day(start.year, start.month, 1, horizon)
    months = [month_day(start.year, start.month, 1, index) for index in range(horizon)]

    baseline = (
        AccountIncomeRate.objects.filter(account_id=OuterRef("pk"), effective_month__lt=start)
        .order_by("-effective_month")
        .values("amount")[:1]
    )
    accounts = list(
        FinancialAccount.objects.filter(household_id=household_id, is_active=True)
        .annotate(baseline_amount=Subquery(baseline))
        .order_by("name", "id")
        .values("id", "name", "baseline_amount")
    )
    rates = defaultdict(list)
    for account in accounts:
        if account["baseline_amount"] is not None:
            rates[account["id"]].append((start, account["baseline_amount"]))
    for account_id, effective, amount in (
        AccountIncomeRate.objects.filter(
            account__household_id=household_id,
            account__is_active=True,
            effective_month__gte=start,
            effective_month__lt=end_exclusive,
        )
        .order_by("account_id", "effective_month")
        .values_list("account_id", "effective_month", "amount")
        .iterator()
    ):
        rates[account_id].append((effective, amount))

    reconciled = {}
    entries = (
        LedgerEntry.objects.filter(
            household_id=household_id,
            account__is_active=True,
            transaction__status="posted",
            transaction__type="income",
            transaction__recurring_income_month__gte=start,
            transaction__recurring_income_month__lt=end_exclusive,
            revision=F("transaction__revision"),
        )
        .order_by()
        .values("account_id", "transaction__recurring_income_month")
        .annotate(
            received=Sum("amount"),
            final_count=Count("id", filter=Q(transaction__recurring_income_final=True)),
        )
    )
    for row in entries:
        reconciled[(row["account_id"], row["transaction__recurring_income_month"])] = row

    due_by_month = defaultdict(lambda: {"amount": ZERO, "count": 0, "purchases": set()})
    purchases = {}
    reserved_current = reserved_overdue = ZERO
    rows = (
        installments(household_id, as_of=today)
        .prefetch_related(None)
        .filter(pending_amount__gt=0)
        .order_by("due_date", "purchase_id", "number")
        .values_list("id", "purchase_id", "purchase__description", "due_date", "pending_amount")
    )
    for _, purchase_id, description, due_date, pending in rows.iterator():
        item = purchases.setdefault(
            purchase_id,
            {
                "purchase_id": purchase_id,
                "description": description,
                "pending_total": ZERO,
                "pending_installments": 0,
                "next_due_date": due_date,
                "next_due_amount": pending,
                "last_due_date": due_date,
            },
        )
        item["pending_total"] += pending
        item["pending_installments"] += 1
        item["last_due_date"] = due_date
        if due_date < current:
            reserved_overdue += pending
        elif due_date < start:
            reserved_current += pending
        elif due_date < end_exclusive:
            bucket = due_by_month[due_date.replace(day=1)]
            bucket["amount"] += pending
            bucket["count"] += 1
            bucket["purchases"].add(purchase_id)

    monthly = []
    for month in months:
        sources = []
        projected = ZERO
        for account in accounts:
            account_rates = rates[account["id"]]
            applicable = next(
                (amount for effective, amount in reversed(account_rates) if effective <= month),
                None,
            )
            reconciliation = reconciled.get((account["id"], month), {})
            received = reconciliation.get("received") or ZERO
            settled = bool(reconciliation.get("final_count"))
            pending = (
                None
                if applicable is None
                else ZERO
                if settled
                else max(applicable - received, ZERO)
            )
            projected += pending or ZERO
            sources.append(
                {
                    "account_id": account["id"],
                    "name": account["name"],
                    "configured": applicable is not None,
                    "configured_amount": applicable,
                    "reconciled_amount": received,
                    "is_settled": settled,
                    "projected_income": pending,
                }
            )
        bucket = due_by_month[month]
        monthly.append(
            {
                "month": month.strftime("%Y-%m"),
                "projected_income": projected,
                "income_sources": sources,
                "pending_installments": bucket["amount"],
                "installment_count": bucket["count"],
                "purchase_count": len(bucket["purchases"]),
                "commitment_percent": rounded_ratio(bucket["amount"], projected, factor=100),
                "income_minus_installments": projected - bucket["amount"],
                "exceeds_income": bucket["amount"] > projected,
            }
        )
    total_pending = sum((row["pending_total"] for row in purchases.values()), ZERO)
    horizon_pending = sum((month["pending_installments"] for month in monthly), ZERO)
    all_due = [row["last_due_date"] for row in purchases.values()]
    highest = max(monthly, key=lambda row: row["pending_installments"], default=None)
    return {
        "as_of": today,
        "start": start,
        "end": end_exclusive - timedelta(days=1),
        "horizon_months": horizon,
        "currency": "ARS",
        "current_funds": current_funds(household_id, today, reserved_current, reserved_overdue),
        "totals": {
            "projected_income": sum((month["projected_income"] for month in monthly), ZERO),
            "horizon_pending_installments": horizon_pending,
            "all_pending_installments": total_pending,
            "pending_beyond_horizon": any(date >= end_exclusive for date in all_due),
            "pending_purchase_count": len(purchases),
            "next_month_commitments": monthly[0]["pending_installments"],
            "highest_commitment_month": highest["month"]
            if highest and highest["pending_installments"] > 0
            else None,
            "last_pending_due_date": max(all_due, default=None),
            "months_with_commitments": sum(month["installment_count"] > 0 for month in monthly),
        },
        "monthly": monthly,
        "purchases": sorted(
            purchases.values(), key=lambda item: (item["next_due_date"], str(item["purchase_id"]))
        ),
    }
