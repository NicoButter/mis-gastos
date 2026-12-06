from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("households", "0002_householddeletionevent"),
        ("transactions", "0008_alter_financialtransaction_account_and_more"),
        ("credit_cards", "0004_financing_guards"),
        ("recurring", "0002_recurring_guards"),
    ]

    operations = [
        migrations.RunSQL(
            """
CREATE OR REPLACE FUNCTION gastio_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1
     AND OLD.household_id::text = current_setting('gastio.deleting_household', true)
  THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Financial history is immutable' USING ERRCODE='23514';
END $$;
CREATE FUNCTION gastio_security_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Security history is immutable' USING ERRCODE='23514';
END $$;
CREATE TRIGGER household_deletion_event_immutable
BEFORE UPDATE OR DELETE ON households_householddeletionevent
FOR EACH ROW EXECUTE FUNCTION gastio_security_event_immutable();
CREATE FUNCTION gastio_delete_household_data() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM households_householddeletionevent e
    JOIN households_householdmembership m
      ON m.household_id = OLD.id AND m.user_id = e.actor_id
    WHERE e.id::text = current_setting('gastio.deletion_event', true)
      AND e.household_id = OLD.id AND m.role = 'owner' AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Household deletion requires an owner and security event'
      USING ERRCODE='23514';
  END IF;
  PERFORM set_config('gastio.deleting_household', OLD.id::text, true);
  DELETE FROM credit_cards_installmentpayment WHERE household_id = OLD.id;
  DELETE FROM credit_cards_cardinstallment WHERE household_id = OLD.id;
  DELETE FROM credit_cards_cardpurchase WHERE household_id = OLD.id;
  DELETE FROM credit_cards_creditcard WHERE household_id = OLD.id;
  DELETE FROM recurring_recurringoccurrence WHERE household_id = OLD.id;
  DELETE FROM recurring_recurringexpense WHERE household_id = OLD.id;
  DELETE FROM transactions_ledgerentry WHERE household_id = OLD.id;
  DELETE FROM transactions_financialtransaction WHERE household_id = OLD.id;
  DELETE FROM transactions_writereceipt WHERE household_id = OLD.id;
  DELETE FROM audit_auditevent WHERE household_id = OLD.id;
  DELETE FROM wallets_accountincomerate WHERE account_id IN
    (SELECT id FROM wallets_financialaccount WHERE household_id = OLD.id);
  DELETE FROM wallets_financialaccount WHERE household_id = OLD.id;
  DELETE FROM categories_category WHERE household_id = OLD.id;
  DELETE FROM households_householdmembership WHERE household_id = OLD.id;
  PERFORM set_config('gastio.deleting_household', '', true);
  RETURN OLD;
END $$;
CREATE TRIGGER household_delete_data BEFORE DELETE ON households_household
FOR EACH ROW EXECUTE FUNCTION gastio_delete_household_data();
""",
            """
DROP TRIGGER household_delete_data ON households_household;
DROP FUNCTION gastio_delete_household_data();
DROP TRIGGER household_deletion_event_immutable ON households_householddeletionevent;
DROP FUNCTION gastio_security_event_immutable();
CREATE OR REPLACE FUNCTION gastio_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Financial history is immutable' USING ERRCODE='23514'; END $$;
""",
        ),
    ]
