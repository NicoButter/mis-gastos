from collections.abc import Mapping
from decimal import Decimal

from django.db import transaction
from django.db.models import Count, F, Q, Sum
from django.utils import timezone
from drf_spectacular.utils import (
    OpenApiParameter,
    extend_schema,
    extend_schema_view,
    inline_serializer,
)
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.models import AuditEvent
from apps.categories.models import Category
from apps.households.models import Household
from apps.households.services import resolve_active_membership

from . import services
from .serializers import (
    AccountInput,
    AccountOutput,
    AuditOutput,
    CategoryInput,
    CategoryOutput,
    ConfirmIncomeInput,
    OperationInput,
    OperationOutput,
    SummaryOutput,
    VoidInput,
)

KEY = OpenApiParameter(
    "Idempotency-Key",
    str,
    OpenApiParameter.HEADER,
    required=True,
    description="UUID; scope hogar/usuario; replay 200, contenido diferente 409.",
)
FILTERS = [
    OpenApiParameter(name, str)
    for name in ["from", "to", "type", "account", "category", "status", "search", "ordering"]
]


class FinancialPagination(PageNumberPagination):
    page_size = 25
    page_size_query_param = "page_size"
    max_page_size = 100


class TenantMixin:
    permission_classes = [IsAuthenticated]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        household_id = request.session.get("active_household_id")
        if not household_id:
            raise ValidationError({"household": "Seleccioná un hogar activo."})
        self.membership = resolve_active_membership(request.user, household_id)
        services.authorize(self.membership)
        expected = request.headers.get("X-Household-ID")
        if expected and expected != str(self.membership.household_id):
            raise services.Conflict("El hogar activo cambió; recargá antes de continuar.")

    def get_serializer_context(self):
        return {**super().get_serializer_context(), "membership": self.membership}

    def mutate(self, request, action_name, input_class, pk=None, partial=False):
        serializer = input_class(data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        result, replay = services.write(
            request.user,
            self.membership.household_id,
            request.headers.get("Idempotency-Key"),
            action_name,
            serializer.validated_data,
            pk,
        )
        return Response(
            result, status=status.HTTP_200_OK if replay or pk else status.HTTP_201_CREATED
        )


@extend_schema_view(
    list=extend_schema(
        parameters=[
            OpenApiParameter("month", str, description="YYYY-MM; resumen mensual, saldo actual")
        ]
    ),
    retrieve=extend_schema(parameters=[OpenApiParameter("month", str)]),
    create=extend_schema(request=AccountInput, responses=AccountOutput, parameters=[KEY]),
    partial_update=extend_schema(request=AccountInput, responses=AccountOutput, parameters=[KEY]),
)
class AccountViewSet(TenantMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = AccountOutput
    pagination_class = FinancialPagination

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return services.accounts(None)
        return services.accounts(
            self.membership.household_id,
            services.monthly_period(self.request.query_params.get("month")),
        ).annotate(
            usage_count=Count(
                "entries",
                filter=Q(
                    entries__transaction__creator=self.request.user,
                    entries__transaction__type="expense",
                    entries__transaction__status="posted",
                    entries__revision=F("entries__transaction__revision"),
                ),
            )
        )

    def create(self, request):
        return self.mutate(request, "account.create", AccountInput)

    def partial_update(self, request, pk=None):
        self.get_object()
        return self.mutate(request, "account.update", AccountInput, pk, partial=True)


@extend_schema_view(
    create=extend_schema(request=CategoryInput, responses=CategoryOutput, parameters=[KEY]),
    partial_update=extend_schema(request=CategoryInput, responses=CategoryOutput, parameters=[KEY]),
)
class CategoryViewSet(TenantMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = CategoryOutput
    pagination_class = FinancialPagination

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return Category.objects.none()
        return (
            Category.objects.filter(household_id=self.membership.household_id)
            .annotate(
                usage_count=Count(
                    "financialtransaction",
                    filter=Q(
                        financialtransaction__creator=self.request.user,
                        financialtransaction__status="posted",
                    ),
                )
            )
            .order_by("type", "name", "id")
        )

    def create(self, request):
        return self.mutate(request, "category.create", CategoryInput)

    def partial_update(self, request, pk=None):
        self.get_object()
        return self.mutate(request, "category.update", CategoryInput, pk, partial=True)


@extend_schema_view(
    list=extend_schema(parameters=FILTERS),
    create=extend_schema(request=OperationInput, responses=OperationOutput, parameters=[KEY]),
    partial_update=extend_schema(
        request=OperationInput, responses=OperationOutput, parameters=[KEY]
    ),
)
class TransactionViewSet(TenantMixin, viewsets.ReadOnlyModelViewSet):
    serializer_class = OperationOutput
    pagination_class = FinancialPagination

    def get_queryset(self):
        if getattr(self, "swagger_fake_view", False):
            return services.operations(None)
        queryset = services.operations(self.membership.household_id)
        params = self.request.query_params
        for key, lookup in [("from", "effective_date__gte"), ("to", "effective_date__lte")]:
            if params.get(key):
                value = serializers.DateField().run_validation(params[key])
                queryset = queryset.filter(**{lookup: value})
        for key in ["type", "status"]:
            if params.get(key):
                allowed = (
                    {"opening", "expense", "income", "transfer", "card_payment"}
                    if key == "type"
                    else {"posted", "voided"}
                )
                if params[key] not in allowed:
                    raise ValidationError({key: "Filtro inválido."})
                queryset = queryset.filter(**{key: params[key]})
        if params.get("account"):
            account_id = serializers.UUIDField().run_validation(params["account"])
            queryset = queryset.filter(Q(account_id=account_id) | Q(destination_id=account_id))
        if params.get("category"):
            queryset = queryset.filter(
                category_id=serializers.UUIDField().run_validation(params["category"])
            )
        if params.get("search"):
            queryset = queryset.filter(description__icontains=params["search"][:200])
        ordering = params.get("ordering", "-effective_date")
        if ordering not in {
            "effective_date",
            "-effective_date",
            "amount",
            "-amount",
            "created_at",
            "-created_at",
        }:
            raise ValidationError({"ordering": "Orden inválido."})
        return queryset.order_by(ordering, "-created_at", "-id")

    def create(self, request):
        return self.mutate(request, "transaction.create", OperationInput)

    def partial_update(self, request, pk=None):
        self.get_object()
        return self.mutate(request, "transaction.update", OperationInput, pk, partial=True)

    @extend_schema(request=VoidInput, responses=OperationOutput, parameters=[KEY])
    @action(detail=True, methods=["post"])
    def void(self, request, pk=None):
        self.get_object()
        return self.mutate(request, "transaction.void", VoidInput, pk)

    @extend_schema(responses=AuditOutput(many=True))
    @action(detail=True, methods=["get"])
    def history(self, request, pk=None):
        obj = self.get_object()
        events = AuditEvent.objects.filter(
            household_id=self.membership.household_id, object_id=obj.pk
        ).select_related("actor")
        page = self.paginate_queryset(events)
        result = [
            {
                "action": event.action,
                "actor_name": event.actor.get_full_name() or event.actor.email,
                "before": event.before,
                "after": event.after,
                "created_at": event.created_at,
            }
            for event in page
        ]
        return self.get_paginated_response(AuditOutput(result, many=True).data)


class TransferView(TenantMixin, APIView):
    @extend_schema(request=OperationInput, responses=OperationOutput, parameters=[KEY])
    def post(self, request):
        if not isinstance(request.data, Mapping) or request.data.get("type") != "transfer":
            raise ValidationError({"type": "Este endpoint sólo acepta transferencias."})
        return self.mutate(request, "transaction.create", OperationInput)


class CurrentIncomeView(TenantMixin, APIView):
    @extend_schema(
        responses=inline_serializer(
            name="CurrentIncomeOutput",
            fields={
                "month": serializers.CharField(),
                "date": serializers.DateField(),
                "accounts": AccountOutput(many=True),
            },
        )
    )
    def get(self, request):
        today = timezone.localdate()
        period = services.monthly_period(today.strftime("%Y-%m"))
        return Response(
            {
                "month": period[0],
                "date": today.isoformat(),
                "accounts": AccountOutput(
                    services.accounts(self.membership.household_id, period).filter(is_active=True),
                    many=True,
                ).data,
            }
        )

    @extend_schema(request=ConfirmIncomeInput, responses=OperationOutput, parameters=[KEY])
    def post(self, request):
        return self.mutate(request, "income.confirm", ConfirmIncomeInput)


class SummaryView(TenantMixin, APIView):
    @extend_schema(
        responses=SummaryOutput,
        parameters=[
            OpenApiParameter(
                "month", str, description="YYYY-MM; mes económico, predeterminado mes local actual"
            )
        ],
    )
    @transaction.atomic
    def get(self, request):
        if (
            not Household.objects.select_for_update()
            .filter(pk=self.membership.household_id)
            .exists()
        ):
            raise NotFound("Hogar no encontrado.")
        services.authorize(resolve_active_membership(request.user, self.membership.household_id))
        period = services.monthly_period(request.query_params.get("month"))
        raw, start, end = period
        current = services.operations(self.membership.household_id).filter(
            status="posted", effective_date__gte=start, effective_date__lt=end
        )
        totals = current.aggregate(
            income=Sum("amount", filter=Q(type="income")),
            expense=Sum("amount", filter=Q(type="expense")),
        )
        income, expense = totals["income"] or Decimal("0"), totals["expense"] or Decimal("0")
        from apps.credit_cards.models import CardInstallment
        from apps.credit_cards.serializers import InstallmentOutput
        from apps.credit_cards.services import installments, purchases
        from apps.recurring.serializers import OccurrenceOutput
        from apps.recurring.services import ensure_occurrences, occurrences

        ensure_occurrences(request.user, self.membership.household_id)
        card_rows = installments(self.membership.household_id)
        monthly_cards = CardInstallment.objects.filter(
            household_id=self.membership.household_id, due_date__gte=start, due_date__lt=end
        )
        expense += monthly_cards.aggregate(total=Sum("amount"))["total"] or Decimal("0")
        pending = card_rows.filter(pending_amount__gt=0)
        today = timezone.localdate()
        _, current_start, current_end = services.monthly_period(today.strftime("%Y-%m"))
        current_installments = (
            installments(self.membership.household_id, as_of=today)
            .filter(due_date__lt=current_end)
            .prefetch_related(None)
        )
        reserved_month = reserved_overdue = Decimal("0")
        for installment in current_installments:
            if installment.due_date < current_start:
                reserved_overdue += installment.pending_amount
            else:
                reserved_month += installment.pending_amount
        selected_installments = (
            installments(self.membership.household_id, as_of=today)
            .filter(due_date__gte=start, due_date__lt=end)
            .prefetch_related(None)
        )
        installment_details = [
            {
                "id": row.pk,
                "description": row.purchase.description,
                "number": row.number,
                "installments_count": row.purchase.installments_count,
                "due_date": row.due_date,
                "amount": row.amount,
                "paid_amount": row.paid_amount,
                "pending_amount": row.pending_amount,
                "is_overdue": row.due_date < today and row.pending_amount > 0,
                "status": (
                    "paid"
                    if row.pending_amount == 0
                    else "partial" if row.paid_amount else "pending"
                ),
            }
            for row in selected_installments
        ]
        purchase_summaries = []
        for purchase in purchases(self.membership.household_id).filter(installments_count__gt=1):
            rows = list(purchase.installments.all())
            paid_count = sum(row.pending_amount == 0 for row in rows)
            purchase_summaries.append(
                {
                    "id": purchase.pk,
                    "description": purchase.description,
                    "card_name": purchase.card.name if purchase.card else None,
                    "creditor": purchase.creditor,
                    "amount": purchase.amount,
                    "installments_count": purchase.installments_count,
                    "paid_installments": paid_count,
                    "remaining_installments": purchase.installments_count - paid_count,
                    "paid_amount": sum((row.paid_amount for row in rows), Decimal("0")),
                    "pending_amount": sum((row.pending_amount for row in rows), Decimal("0")),
                }
            )
        account_list = list(services.accounts(self.membership.household_id, period))
        funds = services.general_available(self.membership.household_id, today)
        pending_income = sum(
            (account.pending_recurring_income for account in account_list), Decimal("0")
        )
        available = {"ARS": Decimal("0")}
        for account in account_list:
            if account.is_active and account.kind in {"cash", "bank", "wallet"}:
                available[account.currency] = (
                    available.get(account.currency, Decimal("0")) + account.balance
                )
        distribution = [
            {
                "category_id": str(item["category_id"]),
                "name": item["category__name"],
                "amount": str(item["total"]),
            }
            for item in current.filter(type="expense")
            .values("category_id", "category__name")
            .annotate(total=Sum("amount"))
            .order_by("-total")
        ]
        card_distribution = monthly_cards.values(
            "purchase__category_id", "purchase__category__name"
        ).annotate(total=Sum("amount"))
        for item in card_distribution:
            existing = next(
                (
                    row
                    for row in distribution
                    if row["category_id"] == str(item["purchase__category_id"])
                ),
                None,
            )
            if existing:
                existing["amount"] = str(Decimal(existing["amount"]) + item["total"])
            else:
                distribution.append(
                    {
                        "category_id": str(item["purchase__category_id"]),
                        "name": item["purchase__category__name"],
                        "amount": str(item["total"]),
                    }
                )
        distribution.sort(key=lambda row: Decimal(row["amount"]), reverse=True)
        return Response(
            SummaryOutput(
                {
                    "available_balances": [
                        {"currency": currency, "amount": amount}
                        for currency, amount in sorted(available.items())
                    ],
                    "installment_purchases": purchase_summaries,
                    "currency": "ARS",
                    "month": raw,
                    "balance": sum((item.balance for item in account_list), Decimal("0")),
                    "general_available": funds,
                    "funds_as_of": today,
                    "pending_current_month": reserved_month,
                    "pending_overdue": reserved_overdue,
                    "spendable": funds - reserved_month - reserved_overdue,
                    "selected_month_installments": installment_details,
                    "financial_intervals": services.financial_intervals(
                        self.membership.household_id, start, end, timezone.localdate()
                    ),
                    "income": income,
                    "pending_recurring_income": pending_income,
                    "projected_income": income + pending_income,
                    "expense": expense,
                    "net": income - expense,
                    "count": current.exclude(type="opening").count(),
                    "accounts": account_list,
                    "recent": list(current[:8]),
                    "distribution": distribution,
                    "card_pending": pending.aggregate(total=Sum("pending_amount"))["total"]
                    or Decimal("0"),
                    "upcoming_recurring": OccurrenceOutput(
                        occurrences(self.membership.household_id).filter(status="pending")[:8],
                        many=True,
                    ).data,
                    "upcoming_installments": InstallmentOutput(pending[:8], many=True).data,
                },
                context={"membership": self.membership},
            ).data
        )
