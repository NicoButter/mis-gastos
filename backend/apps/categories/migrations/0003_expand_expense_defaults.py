from django.db import migrations
from django.utils.text import slugify


def seed(apps, schema_editor):
    Category = apps.get_model("categories", "Category")
    Household = apps.get_model("households", "Household")
    names = [
        "Transferencia",
        "Kiosco",
        "Verdulería",
        "Panadería",
        "Carnicería",
        "Supermercado",
        "Limpieza",
        "Indumentaria",
        "Mascotas",
        "Ferretería",
        "Combustible",
        "Suscripciones",
    ]
    alias = schema_editor.connection.alias
    for household_id in Household.objects.using(alias).values_list("id", flat=True).iterator():
        existing = list(Category.objects.using(alias).filter(household_id=household_id))
        used_slugs = {category.slug for category in existing}
        expense_names = {
            slugify(category.name) for category in existing if category.type == "expense"
        }
        expense_slugs = {category.slug for category in existing if category.type == "expense"}
        for name in names:
            normalized = slugify(name)
            slug = f"expense-{normalized}"
            if normalized in expense_names or slug in expense_slugs:
                continue
            base_slug = slug
            suffix = 2
            while slug in used_slugs:
                slug = f"{base_slug}-{suffix}"
                suffix += 1
            Category.objects.using(alias).create(
                household_id=household_id, name=name, type="expense", slug=slug
            )
            used_slugs.add(slug)
            expense_names.add(normalized)


class Migration(migrations.Migration):
    dependencies = [("categories", "0002_seed_existing_households")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
