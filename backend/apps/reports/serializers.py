from rest_framework import serializers

PERIODS = (
    "current_month",
    "previous_month",
    "last_3_months",
    "last_6_months",
    "last_12_months",
    "current_year",
    "custom",
)
MAX_RANGE_DAYS = 731
MAX_CATEGORIES = 50


class ReportFilters(serializers.Serializer):
    period = serializers.ChoiceField(choices=PERIODS, default="current_month")
    start = serializers.DateField(required=False, help_text="Primer día inclusive (custom).")
    end = serializers.DateField(required=False, help_text="Último día inclusive (custom).")
    category_id = serializers.ListField(
        child=serializers.UUIDField(),
        required=False,
        max_length=MAX_CATEGORIES,
        help_text="Repetí category_id para filtrar por varias categorías de gasto del hogar.",
    )

    def validate(self, attrs):
        start, end = attrs.get("start"), attrs.get("end")
        if attrs["period"] == "custom":
            if start is None or end is None or end < start:
                raise serializers.ValidationError("Indicá un rango válido con start y end.")
            if (end - start).days >= MAX_RANGE_DAYS:
                raise serializers.ValidationError(f"El rango admite hasta {MAX_RANGE_DAYS} días.")
        elif start is not None or end is not None:
            raise serializers.ValidationError("Usá period=custom para indicar fechas.")
        return attrs


class MoneyField(serializers.DecimalField):
    def __init__(self):
        super().__init__(max_digits=28, decimal_places=2, coerce_to_string=True)


class PercentageField(serializers.DecimalField):
    def __init__(self):
        super().__init__(max_digits=32, decimal_places=2, coerce_to_string=True, allow_null=True)


class PeriodTotals(serializers.Serializer):
    effective_income = MoneyField()
    everyday_expenses = MoneyField()
    installments_due = MoneyField()
    total_expenses = MoneyField()
    result = MoneyField()
    margin_percent = PercentageField()
    expense_count = serializers.IntegerField(help_text="Cantidad de gastos cotidianos.")
    average_everyday_expense = MoneyField()


class MonthlyTotals(PeriodTotals):
    month = serializers.CharField()
    is_partial = serializers.BooleanField(help_text="Mes en curso o recortado por el rango.")


class CategoryMonth(serializers.Serializer):
    month = serializers.CharField()
    amount = MoneyField()
    count = serializers.IntegerField()
    average = MoneyField()


class CategoryTotals(serializers.Serializer):
    """Los importes y conteos incluyen gastos cotidianos y cuotas por vencimiento."""

    category_id = serializers.UUIDField(allow_null=True)
    name = serializers.CharField()
    amount = MoneyField()
    percent_of_expenses = PercentageField()
    count = serializers.IntegerField()
    average = MoneyField()
    monthly = CategoryMonth(many=True)


class FundsFlow(serializers.Serializer):
    effective_income = MoneyField()
    everyday_expenses = MoneyField()
    installment_payments = MoneyField()
    opening_balances = MoneyField()
    net = MoneyField()


class ReportOutput(serializers.Serializer):
    period = serializers.ChoiceField(choices=PERIODS)
    start = serializers.DateField()
    end = serializers.DateField()
    as_of = serializers.DateField()
    currency = serializers.CharField()
    totals = PeriodTotals()
    monthly = MonthlyTotals(many=True)
    categories = CategoryTotals(many=True)
    funds_flow = FundsFlow()


class HistoryFilters(ReportFilters):
    search = serializers.CharField(
        required=False, max_length=200, allow_blank=False, trim_whitespace=True
    )
    account_id = serializers.UUIDField(required=False)
    unassigned = serializers.BooleanField(required=False, default=False)
    record_type = serializers.ChoiceField(choices=["expense", "installment"], required=False)
    min_amount = serializers.DecimalField(
        max_digits=18, decimal_places=2, min_value=0, required=False
    )
    max_amount = serializers.DecimalField(
        max_digits=18, decimal_places=2, min_value=0, required=False
    )
    payment_status = serializers.ChoiceField(choices=["pending", "partial", "paid"], required=False)
    ordering = serializers.ChoiceField(
        choices=[
            "date",
            "-date",
            "amount",
            "-amount",
            "category",
            "-category",
            "description",
            "-description",
        ],
        default="-date",
    )
    page = serializers.IntegerField(min_value=1, default=1)
    page_size = serializers.IntegerField(min_value=1, max_value=100, default=25)

    def validate(self, attrs):
        attrs = super().validate(attrs)
        if attrs["unassigned"] and attrs.get("account_id"):
            raise serializers.ValidationError("Elegí una cuenta o gastos sin cuenta.")
        if (
            attrs.get("min_amount") is not None
            and attrs.get("max_amount") is not None
            and attrs["min_amount"] > attrs["max_amount"]
        ):
            raise serializers.ValidationError({"max_amount": "Debe ser mayor o igual al mínimo."})
        return attrs


class HistoryRow(serializers.Serializer):
    id = serializers.UUIDField(source="record_id")
    date = serializers.DateField(source="row_date")
    description = serializers.CharField(source="row_description", allow_blank=True)
    category_id = serializers.UUIDField(source="row_category_id", allow_null=True)
    category_name = serializers.CharField(source="row_category_name", allow_null=True)
    account_id = serializers.UUIDField(source="row_account_id", allow_null=True)
    account_name = serializers.CharField(source="row_account_name", allow_null=True)
    type = serializers.ChoiceField(source="row_type", choices=["expense", "installment"])
    amount = MoneyField()
    installment_number = serializers.IntegerField(source="row_number", allow_null=True)
    installments_count = serializers.IntegerField(source="row_count", allow_null=True)
    payment_status = serializers.ChoiceField(
        source="row_payment_status", choices=["pending", "partial", "paid"], allow_null=True
    )


class HistoryTotals(serializers.Serializer):
    count = serializers.IntegerField()
    expense_count = serializers.IntegerField()
    installment_count = serializers.IntegerField()
    amount = MoneyField()
    everyday_expenses = MoneyField()
    installments_due = MoneyField()
    average_everyday_expense = MoneyField()


class HistoryOutput(serializers.Serializer):
    period = serializers.ChoiceField(choices=PERIODS)
    start = serializers.DateField()
    end = serializers.DateField()
    as_of = serializers.DateField()
    currency = serializers.CharField()
    summary = HistoryTotals()
    count = serializers.IntegerField()
    next = serializers.URLField(allow_null=True)
    previous = serializers.URLField(allow_null=True)
    results = HistoryRow(many=True)


class SavingsFilters(ReportFilters):
    category_id = None


class SavingsMonth(serializers.Serializer):
    month = serializers.CharField()
    is_partial = serializers.BooleanField()
    effective_income = MoneyField()
    everyday_expenses = MoneyField()
    installment_payments = MoneyField()
    effective_outflows = MoneyField()
    effective_savings = MoneyField()
    savings_rate_percent = PercentageField()
    cumulative_savings = MoneyField()
    financial_result = MoneyField()


class SavingsVariation(serializers.Serializer):
    difference = MoneyField()
    percent = PercentageField()


class SavingsComparison(serializers.Serializer):
    previous_month = serializers.CharField()
    current_month = serializers.CharField()
    effective_income = SavingsVariation()
    effective_outflows = SavingsVariation()
    effective_savings = SavingsVariation()
    savings_rate_difference_pp = PercentageField()


class SavingsTotals(serializers.Serializer):
    effective_income = MoneyField()
    effective_outflows = MoneyField()
    financial_result = MoneyField()
    effective_savings = MoneyField()
    savings_rate_percent = PercentageField()
    average_monthly_savings = serializers.DecimalField(
        max_digits=28,
        decimal_places=2,
        coerce_to_string=True,
        allow_null=True,
        help_text="Solo meses completos; null cuando no hay ninguno.",
    )
    positive_months = serializers.IntegerField()
    negative_months = serializers.IntegerField()
    neutral_months = serializers.IntegerField()
    complete_months = serializers.IntegerField()
    partial_months = serializers.IntegerField()
    best_complete_month = SavingsMonth(allow_null=True)
    worst_complete_month = SavingsMonth(allow_null=True)


class CurrentFunds(serializers.Serializer):
    as_of = serializers.DateField()
    accumulated_funds = MoneyField()
    pending_current_month = MoneyField()
    pending_overdue = MoneyField()
    spendable = MoneyField()


class SavingsOutput(serializers.Serializer):
    period = serializers.ChoiceField(choices=PERIODS)
    start = serializers.DateField()
    end = serializers.DateField()
    as_of = serializers.DateField()
    currency = serializers.CharField()
    totals = SavingsTotals()
    monthly = SavingsMonth(many=True)
    comparison = SavingsComparison(allow_null=True)
    current_funds = CurrentFunds()


class ProjectionFilters(serializers.Serializer):
    horizon = serializers.ChoiceField(choices=[3, 6, 12], default=12)


class ProjectionIncomeSource(serializers.Serializer):
    account_id = serializers.UUIDField()
    name = serializers.CharField()
    configured = serializers.BooleanField()
    configured_amount = serializers.DecimalField(
        max_digits=28, decimal_places=2, coerce_to_string=True, allow_null=True
    )
    reconciled_amount = MoneyField()
    is_settled = serializers.BooleanField()
    projected_income = serializers.DecimalField(
        max_digits=28, decimal_places=2, coerce_to_string=True, allow_null=True
    )


class ProjectionMonth(serializers.Serializer):
    month = serializers.CharField()
    projected_income = MoneyField()
    income_sources = ProjectionIncomeSource(many=True)
    pending_installments = MoneyField()
    installment_count = serializers.IntegerField()
    purchase_count = serializers.IntegerField()
    commitment_percent = PercentageField()
    income_minus_installments = MoneyField()
    exceeds_income = serializers.BooleanField()


class ProjectionPurchase(serializers.Serializer):
    purchase_id = serializers.UUIDField()
    description = serializers.CharField()
    pending_total = MoneyField()
    pending_installments = serializers.IntegerField()
    next_due_date = serializers.DateField()
    next_due_amount = MoneyField()
    last_due_date = serializers.DateField()


class ProjectionTotals(serializers.Serializer):
    projected_income = MoneyField()
    horizon_pending_installments = MoneyField()
    all_pending_installments = MoneyField()
    pending_beyond_horizon = serializers.BooleanField()
    pending_purchase_count = serializers.IntegerField()
    next_month_commitments = MoneyField()
    highest_commitment_month = serializers.CharField(allow_null=True)
    last_pending_due_date = serializers.DateField(allow_null=True)
    months_with_commitments = serializers.IntegerField()


class ProjectionOutput(serializers.Serializer):
    as_of = serializers.DateField()
    start = serializers.DateField()
    end = serializers.DateField()
    horizon_months = serializers.IntegerField()
    currency = serializers.CharField()
    current_funds = CurrentFunds()
    totals = ProjectionTotals()
    monthly = ProjectionMonth(many=True)
    purchases = ProjectionPurchase(many=True)
