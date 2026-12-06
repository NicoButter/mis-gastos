from importlib import import_module

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.utils.text import slugify

from apps.categories.models import Category
from apps.categories.services import seed_categories
from apps.households.models import Household
from tests.test_finance import account, payload, post
from tests.test_finance import context as finance_context

context = finance_context
pytestmark = pytest.mark.django_db(transaction=True)

NAMES = [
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


def test_new_household_defaults_preserve_custom_disabled_and_are_idempotent():
    home = Household.objects.create(name="Nuevo")
    custom = Category.objects.create(
        household=home, type="expense", name="PANADERÍA", slug="mi-panaderia", is_active=False
    )
    Category.objects.create(
        household=home, type="income", name="Ingreso personalizado", slug="expense-kiosco"
    )
    seed_categories(home.pk)
    seed_categories(home.pk)
    rows = list(Category.objects.filter(household=home, type="expense"))
    assert all(sum(slugify(row.name) == slugify(name) for row in rows) == 1 for name in NAMES)
    custom.refresh_from_db()
    assert not custom.is_active and custom.name == "PANADERÍA"
    assert (
        Category.objects.get(household=home, type="expense", name="Kiosco").slug
        == "expense-kiosco-2"
    )


def test_migration_preserves_existing_categories_and_seeds_each_household():
    executor = MigrationExecutor(connection)
    targets = executor.loader.graph.leaf_nodes()
    executor.migrate([("categories", "0002_seed_existing_households")])
    old_apps = executor.loader.project_state([("categories", "0002_seed_existing_households")]).apps
    household_model = old_apps.get_model("households", "Household")
    category_model = old_apps.get_model("categories", "Category")
    home = household_model.objects.create(name="Existente")
    other = household_model.objects.create(name="Otro")
    custom = category_model.objects.create(
        household_id=home.pk,
        name="Verduleria",
        type="expense",
        slug="personal-verduleria",
        is_active=False,
    )
    category_model.objects.create(
        household_id=home.pk, name="Bazar", type="income", slug="expense-ferreteria"
    )
    executor = MigrationExecutor(connection)
    executor.migrate(targets)
    migration = import_module("apps.categories.migrations.0003_expand_expense_defaults")
    with connection.schema_editor() as editor:
        migration.seed(executor.loader.project_state(targets).apps, editor)
    for household_id in [home.pk, other.pk]:
        rows = list(Category.objects.filter(household_id=household_id, type="expense"))
        assert all(sum(slugify(row.name) == slugify(name) for row in rows) == 1 for name in NAMES)
    preserved = Category.objects.get(pk=custom.pk)
    assert preserved.name == "Verduleria" and not preserved.is_active
    assert (
        Category.objects.get(household_id=home.pk, name="Ferretería").slug == "expense-ferreteria-2"
    )


def test_transfer_category_is_an_expense_and_internal_transfer_remains_distinct(context):
    client, _, home, _ = context
    source = account(client, "Origen", "100")
    target = account(client, "Destino", "0")
    category = Category.objects.get(household=home, type="expense", name="Transferencia")
    result = post(
        client,
        "transactions",
        payload(
            home,
            source,
            "expense",
            "10",
            category_id=str(category.pk),
        ),
    )
    assert result.status_code == 201 and result.data["type"] == "expense"
    internal = post(
        client,
        "transfers",
        payload(
            home,
            source,
            "transfer",
            "20",
            destination_id=target,
        ),
    )
    assert internal.status_code == 201 and internal.data["category_id"] is None
    summary = client.get("/api/v1/dashboard/summary/?month=2026-10").data
    assert summary["expense"] == "10.00"
