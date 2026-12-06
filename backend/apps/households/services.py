from __future__ import annotations

from uuid import UUID

from django.contrib.auth.models import AnonymousUser
from django.db import connection, transaction
from rest_framework.exceptions import NotAuthenticated, NotFound, PermissionDenied, ValidationError

from .models import Household, HouseholdDeletionEvent, HouseholdMembership


def resolve_active_membership(user, household_id: str | UUID) -> HouseholdMembership:
    """Resolve tenant context server-side before querying tenant-bound objects."""
    if isinstance(user, AnonymousUser) or not user.is_authenticated or not user.is_active:
        raise NotAuthenticated("Se requiere autenticación.")
    try:
        tenant_id = UUID(str(household_id))
    except (TypeError, ValueError) as exc:
        raise ValidationError({"household_id": ["Identificador de hogar inválido."]}) from exc
    try:
        return HouseholdMembership.objects.select_related("household").get(
            user=user, household_id=tenant_id, status=HouseholdMembership.Status.ACTIVE
        )
    except HouseholdMembership.DoesNotExist as exc:
        # A 404 reduces tenant enumeration.
        raise NotFound("Recurso no encontrado.") from exc


ROLE_PERMISSIONS = {
    HouseholdMembership.Role.OWNER: {
        "household.manage",
        "member.manage",
        "transaction.create",
        "reports.view",
    },
    HouseholdMembership.Role.ADMIN: {
        "household.manage",
        "member.manage",
        "transaction.create",
        "reports.view",
    },
    HouseholdMembership.Role.MEMBER: {"transaction.create", "reports.view"},
    HouseholdMembership.Role.LIMITED_ENTRY: {"transaction.create"},
}


def require_household_permission(membership: HouseholdMembership, permission: str) -> None:
    if permission not in ROLE_PERMISSIONS.get(membership.role, set()):
        raise PermissionDenied("No tiene permiso para esta operación.")


@transaction.atomic
def delete_household(user, household_id, confirmation):
    household = Household.objects.select_for_update().filter(pk=household_id).first()
    if household is None:
        raise NotFound("Hogar no encontrado.")
    membership = resolve_active_membership(user, household_id)
    if membership.role != HouseholdMembership.Role.OWNER:
        raise PermissionDenied("Solo el titular puede eliminar el hogar.")
    if confirmation != household.name:
        raise ValidationError({"name": "El nombre no coincide exactamente con el hogar."})

    event = HouseholdDeletionEvent.objects.create(household_id=household.pk, actor=user)
    # The household trigger removes only this household's protected data.
    with connection.cursor() as cursor:
        cursor.execute("SELECT set_config('gastio.deletion_event', %s, true)", [str(event.pk)])
        cursor.execute("DELETE FROM households_household WHERE id = %s", [household.pk])
        cursor.execute("SELECT set_config('gastio.deletion_event', '', true)")
