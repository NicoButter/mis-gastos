from datetime import date

from apps.credit_cards.services import installments
from apps.transactions.services import general_available, monthly_period

from .services import ZERO, financial_report, rounded_ratio


def savings_variation(previous, current, *, savings=False):
    difference = current - previous
    comparable = previous != 0 and (not savings or (previous > 0 and current >= 0))
    return {
        "difference": difference,
        "percent": rounded_ratio(difference, previous, factor=100) if comparable else None,
    }


def current_funds(household_id, today, reserved_current, reserved_overdue):
    funds = general_available(household_id, today)
    return {
        "as_of": today,
        "accumulated_funds": funds,
        "pending_current_month": reserved_current,
        "pending_overdue": reserved_overdue,
        "spendable": funds - reserved_current - reserved_overdue,
    }


def savings_report(household_id, filters, today):
    report = financial_report(household_id, filters, today, include_activity=True)
    monthly = []
    cumulative = ZERO
    for source in report["monthly"]:
        activity = report["_activity"][date.fromisoformat(source["month"] + "-01")]
        income = activity["income"]
        everyday = activity["expense"]
        payments = activity["card_payment"]
        outflows = everyday + payments
        saving = income - outflows
        cumulative += saving
        monthly.append(
            {
                "month": source["month"],
                "is_partial": source["is_partial"],
                "effective_income": income,
                "everyday_expenses": everyday,
                "installment_payments": payments,
                "effective_outflows": outflows,
                "effective_savings": saving,
                "savings_rate_percent": rounded_ratio(saving, income, factor=100),
                "cumulative_savings": cumulative,
                "financial_result": source["result"],
            }
        )
    complete = [row for row in monthly if not row["is_partial"]]
    count = len(complete)
    comparison = None
    if count >= 2:
        previous, current = complete[-2:]
        prev_rate, curr_rate = previous["savings_rate_percent"], current["savings_rate_percent"]
        comparison = {
            "previous_month": previous["month"],
            "current_month": current["month"],
            "effective_income": savings_variation(
                previous["effective_income"], current["effective_income"]
            ),
            "effective_outflows": savings_variation(
                previous["effective_outflows"], current["effective_outflows"]
            ),
            "effective_savings": savings_variation(
                previous["effective_savings"], current["effective_savings"], savings=True
            ),
            "savings_rate_difference_pp": (
                curr_rate - prev_rate if prev_rate is not None and curr_rate is not None else None
            ),
        }
    income = sum((row["effective_income"] for row in monthly), ZERO)
    outflows = sum((row["effective_outflows"] for row in monthly), ZERO)
    _, current_start, next_month = monthly_period(today.strftime("%Y-%m"))
    reserved_current = reserved_overdue = ZERO
    due = (
        installments(household_id, as_of=today)
        .prefetch_related(None)
        .filter(due_date__lt=next_month)
        .order_by()
        .values_list("pk", "due_date", "pending_amount")
    )
    for _, due_date, pending in due.iterator():
        if due_date < current_start:
            reserved_overdue += pending
        else:
            reserved_current += pending
    return {
        "period": report["period"],
        "start": report["start"],
        "end": report["end"],
        "as_of": today,
        "currency": report["currency"],
        "totals": {
            "effective_income": income,
            "effective_outflows": outflows,
            "financial_result": report["totals"]["result"],
            "effective_savings": cumulative,
            "savings_rate_percent": rounded_ratio(cumulative, income, factor=100),
            "average_monthly_savings": rounded_ratio(
                sum((row["effective_savings"] for row in complete), ZERO), count
            ),
            "positive_months": sum(row["effective_savings"] > 0 for row in monthly),
            "negative_months": sum(row["effective_savings"] < 0 for row in monthly),
            "neutral_months": sum(row["effective_savings"] == 0 for row in monthly),
            "complete_months": count,
            "partial_months": len(monthly) - count,
            "best_complete_month": max(
                complete, key=lambda row: row["effective_savings"], default=None
            ),
            "worst_complete_month": min(
                complete, key=lambda row: row["effective_savings"], default=None
            ),
        },
        "monthly": monthly,
        "comparison": comparison,
        "current_funds": current_funds(household_id, today, reserved_current, reserved_overdue),
    }
