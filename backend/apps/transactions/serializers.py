from collections.abc import Mapping
from decimal import Decimal

from django.utils import timezone
from rest_framework import serializers

from apps.categories.models import Category
from apps.wallets.models import FinancialAccount

from .models import FinancialTransaction


class StrictSerializer(serializers.Serializer):
    def to_internal_value(self, data):
        if not isinstance(data, Mapping):
            raise serializers.ValidationError({"non_field_errors": ["Se requiere un objeto JSON."]})
        unknown = set(data) - set(self.fields)
        if unknown:
            raise serializers.ValidationError({key: ["Campo no permitido."] for key in unknown})
        return super().to_internal_value(data)


class AccountInput(StrictSerializer):
    name = serializers.CharField(max_length=120)
    kind = serializers.ChoiceField(choices=FinancialAccount.Kind.choices)
    currency = serializers.ChoiceField(choices=["ARS"], default="ARS")
    description = serializers.CharField(max_length=500, allow_blank=True, default="")
    opening_balance = serializers.DecimalField(
        max_digits=18, decimal_places=2, min_value=Decimal("0"), default=Decimal("0")
    )
    opening_date = serializers.DateField(default=timezone.localdate)
    is_active = serializers.BooleanField(default=True)
    recurring_income_amount = serializers.DecimalField(
        max_digits=18, decimal_places=2, min_value=Decimal("0"), required=False
    )
    recurring_income_month = serializers.RegexField(r"\A[0-9]{4}-[0-9]{2}\Z", required=False)

    def validate(self, attrs):
        if ("recurring_income_amount" in attrs) != ("recurring_income_month" in attrs):
            raise serializers.ValidationError(
                {"recurring_income_month": "Indicá el importe y el mes de vigencia juntos."}
            )
        return attrs


class CategoryInput(StrictSerializer):
    name = serializers.CharField(max_length=100)
    type = serializers.ChoiceField(choices=["income", "expense"])
    slug = serializers.SlugField(max_length=120, required=False)
    is_active = serializers.BooleanField(default=True)
    color = serializers.RegexField(r"^#[0-9a-fA-F]{6}$", allow_blank=True, default="")


class OperationInput(StrictSerializer):
    type = serializers.ChoiceField(choices=["income", "expense", "transfer"])
    amount = serializers.DecimalField(max_digits=18, decimal_places=2, min_value=Decimal("0.01"))
    account_id = serializers.UUIDField(required=False, allow_null=True)
    destination_id = serializers.UUIDField(required=False, allow_null=True)
    category_id = serializers.UUIDField(required=False, allow_null=True)
    effective_date = serializers.DateField(default=timezone.localdate)
    recurring_income_month = serializers.RegexField(
        r"\A[0-9]{4}-[0-9]{2}\Z", required=False, allow_null=True
    )
    recurring_income_final = serializers.BooleanField(required=False)
    description = serializers.CharField(max_length=500, allow_blank=True, default="")
    expected_revision = serializers.IntegerField(min_value=1, required=False)

    def validate_recurring_income_month(self, value):
        if value is None:
            return None
        if value > "9999-11":
            raise serializers.ValidationError("Elegí un mes hasta 9999-11.")
        return serializers.DateField().run_validation(value + "-01")


class VoidInput(StrictSerializer):
    expected_revision = serializers.IntegerField(min_value=1)


class ConfirmIncomeInput(StrictSerializer):
    account_id = serializers.UUIDField()
    month = serializers.RegexField(r"\A[0-9]{4}-[0-9]{2}\Z")


class AccountOutput(serializers.ModelSerializer):
    month = serializers.CharField(read_only=True, required=False)
    monthly_inflow = serializers.DecimalField(
        max_digits=24, decimal_places=2, read_only=True, required=False
    )
    monthly_outflow = serializers.DecimalField(
        max_digits=24, decimal_places=2, read_only=True, required=False
    )
    monthly_income = serializers.DecimalField(
        max_digits=24, decimal_places=2, read_only=True, required=False
    )
    recurring_income_amount = serializers.DecimalField(
        max_digits=18, decimal_places=2, read_only=True, required=False, allow_null=True
    )
    pending_recurring_income = serializers.DecimalField(
        max_digits=18, decimal_places=2, read_only=True
    )
    monthly_expense = serializers.DecimalField(
        max_digits=24, decimal_places=2, read_only=True, required=False
    )
    monthly_opening = serializers.DecimalField(
        max_digits=24, decimal_places=2, read_only=True, required=False
    )
    monthly_transfer_in = serializers.DecimalField(
        max_digits=24, decimal_places=2, read_only=True, required=False
    )
    monthly_transfer_out = serializers.DecimalField(
        max_digits=24, decimal_places=2, read_only=True, required=False
    )
    monthly_card_payments = serializers.DecimalField(
        max_digits=24, decimal_places=2, read_only=True, required=False
    )

    usage_count = serializers.IntegerField(read_only=True, default=0)
    balance = serializers.DecimalField(max_digits=24, decimal_places=2, read_only=True)

    class Meta:
        model = FinancialAccount
        fields = [
            "id",
            "name",
            "kind",
            "currency",
            "description",
            "is_active",
            "balance",
            "month",
            "monthly_inflow",
            "monthly_outflow",
            "monthly_income",
            "recurring_income_amount",
            "pending_recurring_income",
            "monthly_expense",
            "monthly_opening",
            "monthly_transfer_in",
            "monthly_transfer_out",
            "monthly_card_payments",
            "usage_count",
            "created_at",
            "updated_at",
        ]


class CategoryOutput(serializers.ModelSerializer):
    usage_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = Category
        fields = ["id", "name", "type", "slug", "is_active", "color", "usage_count"]


class OperationOutput(serializers.ModelSerializer):
    recurring_income_month = serializers.SerializerMethodField()
    account_id = serializers.UUIDField(read_only=True, allow_null=True)
    destination_id = serializers.UUIDField(read_only=True, allow_null=True)
    category_id = serializers.UUIDField(read_only=True, allow_null=True)
    account_name = serializers.CharField(source="account.name", read_only=True, allow_null=True)
    destination_name = serializers.CharField(
        source="destination.name", read_only=True, default=None
    )
    category_name = serializers.CharField(source="category.name", read_only=True, default=None)
    creator_name = serializers.SerializerMethodField()
    can_edit = serializers.SerializerMethodField()

    def get_recurring_income_month(self, obj) -> str | None:
        return obj.recurring_income_month.isoformat()[:7] if obj.recurring_income_month else None

    def get_creator_name(self, obj) -> str:
        return obj.creator.get_full_name() or obj.creator.email

    def get_can_edit(self, obj) -> bool:
        membership = self.context.get("membership")
        return bool(
            membership
            and not hasattr(obj, "recurring_occurrence")
            and obj.type not in {"opening", "card_payment"}
            and obj.status == "posted"
            and (membership.role in {"owner", "admin"} or membership.user_id == obj.creator_id)
        )

    class Meta:
        model = FinancialTransaction
        fields = [
            "id",
            "type",
            "amount",
            "currency",
            "effective_date",
            "recurring_income_month",
            "recurring_income_final",
            "description",
            "account_id",
            "destination_id",
            "category_id",
            "account_name",
            "destination_name",
            "category_name",
            "creator_name",
            "status",
            "revision",
            "can_edit",
            "created_at",
            "updated_at",
        ]


class AuditOutput(serializers.Serializer):
    action = serializers.CharField()
    actor_name = serializers.CharField()
    before = serializers.JSONField()
    after = serializers.JSONField()
    created_at = serializers.DateTimeField()


class AvailableBalanceOutput(serializers.Serializer):
    currency = serializers.CharField()
    amount = serializers.DecimalField(max_digits=24, decimal_places=2)


class InstallmentPurchaseSummaryOutput(serializers.Serializer):
    id = serializers.UUIDField()
    description = serializers.CharField()
    card_name = serializers.CharField(allow_null=True)
    creditor = serializers.CharField(allow_blank=True)
    amount = serializers.DecimalField(max_digits=24, decimal_places=2)
    installments_count = serializers.IntegerField()
    paid_installments = serializers.IntegerField()
    remaining_installments = serializers.IntegerField()
    paid_amount = serializers.DecimalField(max_digits=24, decimal_places=2)
    pending_amount = serializers.DecimalField(max_digits=24, decimal_places=2)


class FinancialIntervalOutput(serializers.Serializer):
    start = serializers.DateField()
    end = serializers.DateField()
    sources = serializers.ListField(child=serializers.CharField())
    before_first_receipt = serializers.BooleanField()
    empty_before_receipt = serializers.BooleanField()
    opening = serializers.DecimalField(max_digits=24, decimal_places=2)
    income = serializers.DecimalField(max_digits=24, decimal_places=2)
    expense = serializers.DecimalField(max_digits=24, decimal_places=2)
    other = serializers.DecimalField(max_digits=24, decimal_places=2)
    closing = serializers.DecimalField(max_digits=24, decimal_places=2)


class MonthlyInstallmentOutput(serializers.Serializer):
    id = serializers.UUIDField()
    description = serializers.CharField()
    number = serializers.IntegerField()
    installments_count = serializers.IntegerField()
    due_date = serializers.DateField()
    amount = serializers.DecimalField(max_digits=18, decimal_places=2)
    paid_amount = serializers.DecimalField(max_digits=24, decimal_places=2)
    pending_amount = serializers.DecimalField(max_digits=24, decimal_places=2)
    status = serializers.CharField()
    is_overdue = serializers.BooleanField()


class SummaryOutput(serializers.Serializer):
    installment_purchases = InstallmentPurchaseSummaryOutput(many=True)
    available_balances = AvailableBalanceOutput(many=True)
    currency = serializers.CharField()
    month = serializers.CharField()
    balance = serializers.DecimalField(max_digits=24, decimal_places=2)
    general_available = serializers.DecimalField(max_digits=24, decimal_places=2)
    funds_as_of = serializers.DateField()
    pending_current_month = serializers.DecimalField(max_digits=24, decimal_places=2)
    pending_overdue = serializers.DecimalField(max_digits=24, decimal_places=2)
    spendable = serializers.DecimalField(max_digits=24, decimal_places=2)
    selected_month_installments = MonthlyInstallmentOutput(many=True)
    financial_intervals = FinancialIntervalOutput(many=True)
    income = serializers.DecimalField(max_digits=24, decimal_places=2)
    pending_recurring_income = serializers.DecimalField(max_digits=24, decimal_places=2)
    projected_income = serializers.DecimalField(max_digits=24, decimal_places=2)
    expense = serializers.DecimalField(max_digits=24, decimal_places=2)
    net = serializers.DecimalField(max_digits=24, decimal_places=2)
    count = serializers.IntegerField()
    accounts = AccountOutput(many=True)
    recent = OperationOutput(many=True)
    card_pending = serializers.DecimalField(max_digits=24, decimal_places=2)
    upcoming_recurring = serializers.ListField(child=serializers.DictField())
    upcoming_installments = serializers.ListField(child=serializers.DictField())
    distribution = serializers.ListField(child=serializers.DictField())
