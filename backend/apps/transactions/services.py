import hashlib
import json
import re
from datetime import date, timedelta
from decimal import Decimal
from uuid import UUID

from django.core.serializers.json import DjangoJSONEncoder
from django.db import transaction
from django.db.models import Count, DecimalField, F, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce
from django.utils import timezone
from django.utils.text import slugify
from rest_framework.exceptions import APIException, NotFound, PermissionDenied, ValidationError

from apps.audit.models import AuditEvent
from apps.categories.models import Category
from apps.households.models import Household, HouseholdMembership
from apps.households.services import resolve_active_membership
from apps.wallets.models import AccountIncomeRate, FinancialAccount

from .models import FinancialTransaction, LedgerEntry, WriteReceipt
from .serializers import AccountOutput, CategoryOutput, OperationOutput


class Conflict(APIException):
    status_code = 409
    default_detail = "La operación cambió o la clave de idempotencia ya fue utilizada."
    default_code = "CONFLICT"


def authorize(membership, manage=False):
    if membership.role not in ({"owner", "admin"} if manage else {"owner", "admin", "member"}):
        raise PermissionDenied("Permiso financiero insuficiente.")


def monthly_period(raw=None):
    raw = raw if raw is not None else timezone.localdate().strftime("%Y-%m")
    try:
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}", raw):
            raise ValueError
        start = date.fromisoformat(raw + "-01")
        end = date(start.year + (start.month == 12), start.month % 12 + 1, 1)
    except (ValueError, TypeError) as exc:
        raise ValidationError({"month": "Usá YYYY-MM dentro del rango 0001-01 a 9999-11."}) from exc
    return raw, start, end


def accounts(household_id, period=None):
    current = Q(
        entries__transaction__status="posted",
        entries__revision=F("entries__transaction__revision"),
    )

    def total(condition, sign=1):
        return (
            Coalesce(
                Sum("entries__amount", filter=condition),
                Value(Decimal("0")),
                output_field=DecimalField(max_digits=24, decimal_places=2),
            )
            * sign
        )

    annotations = {"balance": total(current)}
    if period:
        raw, start, end = period
        monthly = current & Q(
            entries__transaction__effective_date__gte=start,
            entries__transaction__effective_date__lt=end,
        )
        reconciled = current & Q(
            entries__transaction__type="income",
            entries__transaction__recurring_income_month=start,
        )
        annotations.update(
            month=Value(raw),
            monthly_inflow=total(monthly & Q(entries__amount__gt=0)),
            monthly_outflow=total(monthly & Q(entries__amount__lt=0), -1),
            monthly_income=total(monthly & Q(entries__transaction__type="income")),
            recurring_income_received=total(reconciled),
            recurring_income_settled=Count(
                "entries", filter=reconciled & Q(entries__transaction__recurring_income_final=True)
            ),
            recurring_income_amount=Subquery(
                AccountIncomeRate.objects.filter(
                    account_id=OuterRef("pk"), effective_month__lte=start
                )
                .order_by("-effective_month")
                .values("amount")[:1]
            ),
            monthly_expense=total(monthly & Q(entries__transaction__type="expense"), -1),
            monthly_opening=total(monthly & Q(entries__transaction__type="opening")),
            monthly_transfer_in=total(
                monthly & Q(entries__transaction__type="transfer", entries__amount__gt=0)
            ),
            monthly_transfer_out=total(
                monthly & Q(entries__transaction__type="transfer", entries__amount__lt=0), -1
            ),
            monthly_card_payments=total(monthly & Q(entries__transaction__type="card_payment"), -1),
        )
    return (
        FinancialAccount.objects.filter(household_id=household_id)
        .annotate(**annotations)
        .order_by("name", "id")
    )


def general_available(household_id, today):
    ledger_total = LedgerEntry.objects.filter(
        household_id=household_id,
        transaction__status="posted",
        transaction__effective_date__lte=today,
        revision=F("transaction__revision"),
    ).aggregate(total=Sum("amount"))["total"] or Decimal("0")
    unassigned = FinancialTransaction.objects.filter(
        household_id=household_id,
        type="expense",
        status="posted",
        account__isnull=True,
        effective_date__lte=today,
    ).aggregate(total=Sum("amount"))["total"] or Decimal("0")
    return ledger_total - unassigned


def financial_intervals(household_id, start, end, today):
    if start > today:
        return []
    last_day = min(end - timedelta(days=1), today)
    rows = list(
        FinancialTransaction.objects.filter(
            household_id=household_id,
            status="posted",
            effective_date__gte=start,
            effective_date__lte=last_day,
        )
        .select_related("account")
        .order_by("effective_date", "id")
    )
    boundaries = {}
    for row in rows:
        if row.type == "income" and row.recurring_income_month is not None:
            boundaries.setdefault(row.effective_date, set()).add(row.account.name)

    opening = (
        general_available(household_id, start - timedelta(days=1))
        if start > date.min
        else Decimal("0")
    )
    intervals = []
    beginnings = [(start, [])] + [(day, sorted(names)) for day, names in sorted(boundaries.items())]
    for index, (beginning, sources) in enumerate(beginnings):
        next_start = beginnings[index + 1][0] if index + 1 < len(beginnings) else None
        ending = (
            next_start - timedelta(days=1) if next_start and next_start > beginning else last_day
        )
        if next_start == beginning:
            ending = beginning
            movements = []
        else:
            movements = [
                row
                for row in rows
                if row.effective_date >= beginning
                and (not next_start or row.effective_date < next_start)
            ]
        income = sum((row.amount for row in movements if row.type == "income"), Decimal("0"))
        expense = sum((row.amount for row in movements if row.type == "expense"), Decimal("0"))
        other = sum(
            (
                row.amount if row.type == "opening" else -row.amount
                for row in movements
                if row.type in {"opening", "card_payment"}
            ),
            Decimal("0"),
        )
        closing = opening + income - expense + other
        intervals.append(
            {
                "start": beginning,
                "end": ending,
                "sources": sources,
                "before_first_receipt": index == 0,
                "empty_before_receipt": next_start == beginning,
                "opening": opening,
                "income": income,
                "expense": expense,
                "other": other,
                "closing": closing,
            }
        )
        opening = closing
    return intervals


def save_income_rate(membership, account, month, amount):
    try:
        _, effective_month, _ = monthly_period(month)
    except ValidationError as exc:
        raise ValidationError({"recurring_income_month": exc.detail["month"]}) from exc
    if effective_month < timezone.localdate().replace(day=1):
        raise ValidationError({"recurring_income_month": "Elegí el mes actual o uno posterior."})
    rate, created = AccountIncomeRate.objects.get_or_create(
        account=account, effective_month=effective_month, defaults={"amount": amount}
    )
    if created:
        audit(membership, "account_income.create", rate)
    elif rate.amount != amount:
        before = snapshot(rate)
        rate.amount = amount
        rate.save(update_fields=["amount"])
        audit(membership, "account_income.update", rate, before)


def operations(household_id):
    return FinancialTransaction.objects.filter(household_id=household_id).select_related(
        "account", "destination", "category", "creator", "recurring_occurrence"
    )


def snapshot(obj):
    from django.forms.models import model_to_dict

    return json.loads(json.dumps(model_to_dict(obj), cls=DjangoJSONEncoder))


def audit(membership, action, obj, before=None):
    AuditEvent.objects.create(
        household_id=membership.household_id,
        actor=membership.user,
        action=action,
        object_type=obj._meta.model_name,
        object_id=obj.pk,
        before=before or {},
        after=snapshot(obj),
    )


def scoped(model, membership, pk):
    try:
        return model.objects.get(household_id=membership.household_id, pk=pk)
    except model.DoesNotExist as exc:
        raise NotFound("Recurso no encontrado.") from exc


def validate_operation(membership, data, previous=None):
    account_id = data.get("account_id")
    if not account_id and data["type"] != "expense":
        raise ValidationError({"account_id": "Seleccioná una cuenta."})
    account = scoped(FinancialAccount, membership, account_id) if account_id else None
    if account and not account.is_active:
        raise ValidationError({"account_id": "La cuenta está archivada."})
    income_month = data.get("recurring_income_month")
    income_final = data.get("recurring_income_final", False)
    if income_final and not income_month:
        raise ValidationError({"recurring_income_month": "Elegí el mes del ingreso previsto."})
    if income_month:
        if data["type"] != "income":
            raise ValidationError({"recurring_income_month": "Solo se pueden conciliar ingresos."})
        same_forecast = (
            previous
            and previous.account_id == account.pk
            and previous.recurring_income_month == income_month
        )
        if not same_forecast:
            rate = (
                AccountIncomeRate.objects.filter(account=account, effective_month__lte=income_month)
                .order_by("-effective_month")
                .first()
            )
            if not rate or not rate.amount:
                raise ValidationError(
                    {"recurring_income_month": "No hay una previsión recurrente para ese mes."}
                )
    destination = category = None
    if data["type"] == "transfer":
        if data.get("category_id") or not data.get("destination_id"):
            raise ValidationError(
                {"destination_id": "Elegí destino; la transferencia no tiene categoría."}
            )
        destination = scoped(FinancialAccount, membership, data["destination_id"])
        if (
            destination == account
            or not destination.is_active
            or destination.currency != account.currency
        ):
            raise ValidationError(
                {"destination_id": "Debe ser otra cuenta activa de la misma moneda."}
            )
    else:
        if data.get("destination_id") or not data.get("category_id"):
            raise ValidationError(
                {"category_id": "Elegí una categoría; no corresponde cuenta destino."}
            )
        category = scoped(Category, membership, data["category_id"])
        if not category.is_active or category.type != data["type"]:
            raise ValidationError({"category_id": "Categoría inactiva o de otro tipo."})
    return {
        "account": account,
        "destination": destination,
        "category": category,
        "currency": account.currency if account else "ARS",
        "recurring_income_month": income_month,
        "recurring_income_final": income_final,
    }


def post_entries(obj):
    if obj.account_id is None:
        return
    sign = -1 if obj.type in {"expense", "transfer", "card_payment"} else 1
    entries = [
        LedgerEntry(
            household_id=obj.household_id,
            transaction=obj,
            revision=obj.revision,
            account=obj.account,
            amount=obj.amount * sign,
        )
    ]
    if obj.destination_id:
        entries.append(
            LedgerEntry(
                household_id=obj.household_id,
                transaction=obj,
                revision=obj.revision,
                account=obj.destination,
                amount=obj.amount,
            )
        )
    LedgerEntry.objects.bulk_create(entries)


@transaction.atomic
def write(user, household_id, key, action, data, pk=None):
    """Lock one household for deterministic concurrent writes and retry receipts."""
    try:
        key = UUID(str(key))
    except (ValueError, TypeError) as exc:
        raise ValidationError({"Idempotency-Key": "Se requiere una clave UUID."}) from exc
    if not Household.objects.select_for_update().filter(pk=household_id).exists():
        raise NotFound("Hogar no encontrado.")
    membership = resolve_active_membership(user, household_id)
    membership = HouseholdMembership.objects.select_for_update().get(pk=membership.pk)
    if membership.status != "active":
        raise PermissionDenied("La membresía ya no está activa.")
    authorize(
        membership,
        manage=action.startswith(("account", "category"))
        or action in {"card.create", "card.update"},
    )
    fingerprint = hashlib.sha256(
        json.dumps(
            {"action": action, "pk": str(pk), "data": data}, cls=DjangoJSONEncoder, sort_keys=True
        ).encode()
    ).hexdigest()
    receipt = WriteReceipt.objects.filter(household_id=household_id, actor=user, key=key).first()
    if receipt:
        if receipt.fingerprint != fingerprint:
            raise Conflict()
        return receipt.response, True
    if action == "income.confirm":
        today = timezone.localdate()
        raw, start, end = monthly_period()
        if data["month"] != raw:
            raise ValidationError({"month": "El mes actual cambió. Actualizá el panel."})
        account = scoped(FinancialAccount, membership, data["account_id"])
        if not account.is_active:
            raise ValidationError({"account_id": "La cuenta está archivada."})
        account = accounts(household_id, (raw, start, end)).get(pk=account.pk)
        amount = account.pending_recurring_income
        if not account.recurring_income_amount or amount <= 0:
            raise ValidationError({"account_id": "Esta cuenta no tiene un cobro pendiente."})
        if FinancialTransaction.objects.filter(
            household_id=household_id,
            account=account,
            type="income",
            status="posted",
            effective_date__gte=start,
            effective_date__lt=end,
            recurring_income_month__isnull=True,
        ).exists():
            raise ValidationError(
                {
                    "account_id": "Hay ingresos sin conciliar. Revisalos en Movimientos y "
                    "concilialos o corregilos antes de confirmar el cobro."
                }
            )
        category = Category.objects.filter(
            household_id=household_id, slug="income-sueldo", type="income", is_active=True
        ).first()
        if not category:
            raise ValidationError(
                {"category": "Activá la categoría Sueldo para confirmar el cobro."}
            )
        obj = FinancialTransaction.objects.create(
            household_id=household_id,
            creator=user,
            type="income",
            amount=amount,
            account=account,
            category=category,
            effective_date=today,
            recurring_income_month=start,
            recurring_income_final=True,
            description="Ingreso recurrente",
        )
        post_entries(obj)
        audit(membership, "transaction.create", obj)
        result = OperationOutput(
            operations(household_id).get(pk=obj.pk), context={"membership": membership}
        ).data
    elif action.startswith("card"):
        from apps.credit_cards.services import mutate

        result = mutate(membership, action, data, pk)
    elif action.startswith("recurring"):
        from apps.recurring.services import mutate

        result = mutate(membership, action, data, pk)
    elif action in {"account.create", "account.update"}:
        fields = dict(data)
        income_month = fields.pop("recurring_income_month", None)
        income_amount = fields.pop("recurring_income_amount", None)
        if action == "account.create":
            opening = fields.pop("opening_balance")
            opening_date = fields.pop("opening_date")
            if not fields.get("is_active", True):
                raise ValidationError({"is_active": "Creá la cuenta activa antes de archivarla."})
            obj = FinancialAccount.objects.create(household_id=household_id, **fields)
            audit(membership, action, obj)
            if opening:
                operation = FinancialTransaction.objects.create(
                    household_id=household_id,
                    creator=user,
                    type="opening",
                    amount=opening,
                    account=obj,
                    effective_date=opening_date,
                    description="Saldo inicial",
                )
                post_entries(operation)
                audit(membership, "opening.create", operation)
        else:
            obj = scoped(FinancialAccount, membership, pk)
            if set(fields) - {"name", "kind", "description", "is_active"}:
                raise ValidationError("La moneda y apertura no se pueden modificar.")
            if fields:
                before = snapshot(obj)
                for field, value in fields.items():
                    setattr(obj, field, value)
                obj.save()
                audit(membership, action, obj, before)
        if income_month is not None:
            save_income_rate(membership, obj, income_month, income_amount)
        result = AccountOutput(accounts(household_id).get(pk=obj.pk)).data
    elif action.startswith("category"):
        if action == "category.create":
            fields = dict(data)
            fields.setdefault("slug", f'{data["type"]}-{slugify(data["name"])}')
            if Category.objects.filter(household_id=household_id, slug=fields["slug"]).exists():
                raise ValidationError({"slug": "Este identificador ya existe."})
            obj = Category.objects.create(household_id=household_id, **fields)
            before = {}
        else:
            obj = scoped(Category, membership, pk)
            if "slug" in data or ("type" in data and data["type"] != obj.type):
                raise ValidationError("El identificador y tipo de categoría son estables.")
            before = snapshot(obj)
            for field, value in data.items():
                setattr(obj, field, value)
            obj.save()
        audit(membership, action, obj, before)
        result = CategoryOutput(obj).data
    else:
        if action == "transaction.create":
            if "expected_revision" in data:
                raise ValidationError("La revisión sólo corresponde a correcciones.")
            fields = validate_operation(membership, data)
            obj = FinancialTransaction.objects.create(
                household_id=household_id,
                creator=user,
                **fields,
                **{k: data[k] for k in ["type", "amount", "effective_date", "description"]},
            )
            post_entries(obj)
            before = {}
        else:
            obj = scoped(FinancialTransaction, membership, pk)
            if membership.role == "member" and obj.creator_id != user.pk:
                raise PermissionDenied("Sólo podés corregir tus propios movimientos.")
            if hasattr(obj, "recurring_occurrence"):
                raise ValidationError("Los pagos recurrentes son inmutables.")
            if obj.type == "card_payment":
                raise ValidationError("Los pagos de cuotas son inmutables.")
            if obj.type == "opening":
                raise ValidationError(
                    "La apertura es inmutable; registrá una operación de ajuste explícita."
                )
            if obj.revision != data.get("expected_revision"):
                raise Conflict()
            if obj.status == "voided":
                raise Conflict("El movimiento ya está anulado.")
            before = snapshot(obj)
            if action == "transaction.void":
                obj.status = "voided"
            else:
                merged = {
                    "type": obj.type,
                    "amount": obj.amount,
                    "account_id": obj.account_id,
                    "destination_id": obj.destination_id,
                    "category_id": obj.category_id,
                    "effective_date": obj.effective_date,
                    "description": obj.description,
                    "recurring_income_month": obj.recurring_income_month,
                    "recurring_income_final": (
                        obj.recurring_income_final
                        and data.get("recurring_income_month", obj.recurring_income_month)
                        is not None
                    ),
                    **data,
                }
                if merged["type"] != obj.type:
                    raise ValidationError("El tipo de operación es inmutable.")
                for field, value in validate_operation(membership, merged, obj).items():
                    setattr(obj, field, value)
                for field in ["amount", "effective_date", "description"]:
                    setattr(obj, field, merged[field])
                obj.revision += 1
            obj.save()
            if obj.status == "posted":
                post_entries(obj)
        audit(membership, action, obj, before)
        result = OperationOutput(
            operations(household_id).get(pk=obj.pk), context={"membership": membership}
        ).data
    result = json.loads(json.dumps(result, cls=DjangoJSONEncoder))
    WriteReceipt.objects.create(
        household_id=household_id, actor=user, key=key, fingerprint=fingerprint, response=result
    )
    return result, False
