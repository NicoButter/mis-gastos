import uuid
from decimal import Decimal

from django.db import models


class FinancialAccount(models.Model):
    class Kind(models.TextChoices):
        CASH = "cash", "Efectivo"
        BANK = "bank", "Banco"
        WALLET = "wallet", "Billetera virtual"
        OTHER = "other", "Otra cuenta"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    household = models.ForeignKey("households.Household", on_delete=models.PROTECT)
    name = models.CharField(max_length=120)
    kind = models.CharField(max_length=10, choices=Kind.choices)
    currency = models.CharField(max_length=3, default="ARS")
    description = models.CharField(max_length=500, blank=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    @property
    def pending_recurring_income(self):
        if getattr(self, "recurring_income_settled", False):
            return Decimal("0")
        expected = getattr(self, "recurring_income_amount", None) or Decimal("0")
        received = getattr(self, "recurring_income_received", Decimal("0"))
        return max(expected - received, Decimal("0"))

    class Meta:
        ordering = ["name", "id"]
        constraints = [
            models.CheckConstraint(condition=models.Q(currency="ARS"), name="account_ars_only"),
            models.CheckConstraint(
                condition=models.Q(kind__in=["cash", "bank", "wallet", "other"]),
                name="account_valid_kind",
            ),
        ]
        indexes = [models.Index(fields=["household", "is_active"])]


class AccountIncomeRate(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    account = models.ForeignKey(FinancialAccount, on_delete=models.PROTECT)
    effective_month = models.DateField()
    amount = models.DecimalField(max_digits=18, decimal_places=2)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["account", "effective_month"], name="account_income_rate_unique_month"
            ),
            models.CheckConstraint(
                condition=models.Q(amount__gte=0, effective_month__day=1),
                name="account_income_rate_valid",
            ),
        ]
