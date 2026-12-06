from django.db import transaction
from django.utils.text import slugify

from apps.households.models import Household

from .models import Category

DEFAULTS = {
    "expense": [
        "Supermercado",
        "Alimentación",
        "Transporte",
        "Combustible",
        "Vivienda",
        "Servicios",
        "Salud",
        "Educación",
        "Mascotas",
        "Entretenimiento",
        "Impuestos",
        "Suscripciones",
        "Otros gastos",
        "Transferencia",
        "Kiosco",
        "Verdulería",
        "Panadería",
        "Carnicería",
        "Limpieza",
        "Indumentaria",
        "Ferretería",
    ],
    "income": ["Sueldo", "Trabajo independiente", "Ventas", "Reintegros", "Otros ingresos"],
}


@transaction.atomic
def seed_categories(household_id):
    """Explicit, serialized, idempotent seed; never creates financial data."""
    Household.objects.select_for_update().get(pk=household_id)
    for kind, names in DEFAULTS.items():
        existing = list(Category.objects.filter(household_id=household_id))
        used_slugs = {category.slug for category in existing}
        names_in_type = {slugify(category.name) for category in existing if category.type == kind}
        for name in names:
            normalized = slugify(name)
            slug = f"{kind}-{normalized}"
            if normalized in names_in_type or any(
                category.slug == slug and category.type == kind for category in existing
            ):
                continue
            base_slug = slug
            suffix = 2
            while slug in used_slugs:
                slug = f"{base_slug}-{suffix}"
                suffix += 1
            Category.objects.get_or_create(
                household_id=household_id,
                slug=slug,
                defaults={"name": name, "type": kind},
            )
            used_slugs.add(slug)
            names_in_type.add(normalized)
