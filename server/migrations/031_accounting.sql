-- Accounting access is separate from FIN: IT can inspect owner-managed books, not sales,
-- operations, health data, or partnership books. Existing FIN grants and write rules are unchanged.
INSERT INTO permission (code, description, is_read_only)
VALUES ('accounting.read', 'Read accounting ledgers and reports within authorised units', true)
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permission (role_id, permission_code)
SELECT r.id, 'accounting.read' FROM role r
WHERE (r.tenant_id IS NULL AND r.code = 'IT_ADMIN') OR
      (r.code <> 'CASHIER' AND EXISTS (SELECT 1 FROM role_permission rp
        WHERE rp.role_id = r.id AND rp.permission_code IN ('fin.read','fin.write')))
ON CONFLICT DO NOTHING;

-- Cashiers get a dedicated daily-expense permission, not Accounting.
INSERT INTO permission (code, description, is_read_only)
VALUES ('expenses.record', 'Record and view own daily operating expenses', false)
ON CONFLICT (code) DO NOTHING;
INSERT INTO role_permission (role_id, permission_code)
SELECT id, 'expenses.record' FROM role WHERE tenant_id IS NULL AND code = 'CASHIER'
ON CONFLICT DO NOTHING;
UPDATE role SET description = 'Manages user accounts and role assignments; read-only accounting in owner-managed units.'
WHERE tenant_id IS NULL AND code = 'IT_ADMIN';

-- Accounting permission is enforced at the database boundary. Cashier-only sessions
-- can see account names needed for expense recording and only today's own expense postings.
DROP POLICY account_read ON ledger_account;
DROP POLICY period_read ON fiscal_period;
DROP POLICY entry_read ON journal_entry;
DROP POLICY line_read ON journal_line;
CREATE POLICY account_read ON ledger_account FOR SELECT TO giddy_app
USING (tenant_id = sec.current_tenant_id() AND
  (sec.has_perm('accounting.read', business_unit_id) OR
   (sec.has_perm('expenses.record', business_unit_id) AND code IN ('1000','1020','5500','5510','5520','5530','5540'))));
CREATE POLICY period_read ON fiscal_period FOR SELECT TO giddy_app
USING (tenant_id = sec.current_tenant_id() AND sec.has_perm('accounting.read', business_unit_id));
CREATE POLICY entry_read ON journal_entry FOR SELECT TO giddy_app
USING (tenant_id = sec.current_tenant_id() AND
  (sec.has_perm('accounting.read', business_unit_id) OR
   (sec.has_perm('expenses.record', business_unit_id) AND source_doc_type = 'manual_expense'
    AND posted_by = sec.current_user_id() AND EXISTS
     (SELECT 1 FROM business_unit bu WHERE bu.id = journal_entry.business_unit_id
       AND journal_entry.entry_date = (now() AT TIME ZONE bu.time_zone)::date))));
CREATE POLICY line_read ON journal_line FOR SELECT TO giddy_app
USING (tenant_id = sec.current_tenant_id() AND
  (sec.has_perm('accounting.read', business_unit_id) OR
   (sec.has_perm('expenses.record', business_unit_id) AND EXISTS
    (SELECT 1 FROM journal_entry e WHERE e.id = journal_line.journal_entry_id
      AND e.source_doc_type = 'manual_expense' AND e.posted_by = sec.current_user_id()))));
-- The deferred balance constraint must see every line regardless of the posting user's
-- read permissions. It reveals no data and remains callable only as a trigger.
ALTER FUNCTION fin.check_entry_balanced() SECURITY DEFINER;
ALTER FUNCTION fin.check_entry_balanced() SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION fin.check_entry_balanced() FROM PUBLIC;

-- New expenses are paid operating expenses, not inventory receipts, supplier invoices or settlements.
CREATE FUNCTION fin.ensure_operating_expenses(p_bu uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO ledger_account (tenant_id, business_unit_id, code, name, account_type, is_system)
  SELECT bu.tenant_id, bu.id, a.code, a.name, 'expense', true
  FROM business_unit bu, (VALUES ('5500','General operating expenses'), ('5510','Utilities'),
       ('5520','Cleaning and maintenance'), ('5530','Marketing and promotion'),
       ('5540','Office and administrative expenses')) AS a(code,name)
  WHERE bu.id = p_bu ON CONFLICT (business_unit_id, code) DO NOTHING
$$;
CREATE FUNCTION fin.business_unit_expense_chart() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM fin.ensure_operating_expenses(NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER business_unit_expense_chart AFTER INSERT ON business_unit
FOR EACH ROW EXECUTE FUNCTION fin.business_unit_expense_chart();
SELECT fin.ensure_operating_expenses(id) FROM business_unit;

-- Guard duplicate submissions even if requests race or a network response is lost.
CREATE UNIQUE INDEX journal_manual_expense_reference ON journal_entry (business_unit_id, source_doc_id)
WHERE source_doc_type = 'manual_expense';

CREATE FUNCTION fin.record_expense(p_bu uuid, p_date date, p_account text, p_payment text,
                                    p_amount numeric, p_memo text, p_reference uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE bu business_unit%ROWTYPE; v_period uuid; v_id bigint; v_status period_status; v_owner boolean; v_cashier boolean;
BEGIN
  SELECT * INTO bu FROM business_unit WHERE id = p_bu AND tenant_id = sec.current_tenant_id() AND is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unit unavailable' USING ERRCODE = '42501'; END IF;
  v_owner := sec.has_scope(p_bu, 'FIN', true) AND sec.has_scope(p_bu, 'CFG', true);
  v_cashier := sec.has_perm('expenses.record', p_bu);
  IF NOT (v_owner OR v_cashier) THEN
    RAISE EXCEPTION 'You are not authorised to record expenses in this unit' USING ERRCODE = '42501';
  END IF;
  IF NOT v_owner AND p_date IS DISTINCT FROM (now() AT TIME ZONE bu.time_zone)::date THEN
    RAISE EXCEPTION 'Cashiers may only record expenses for the current business day' USING ERRCODE = '23514';
  END IF;
  IF p_date IS NULL OR p_date > (now() AT TIME ZONE bu.time_zone)::date OR
      p_account IS NULL OR p_account NOT IN ('5500','5510','5520','5530','5540') OR
      p_payment IS NULL OR p_payment NOT IN ('1000','1020') OR
      p_amount IS NULL OR p_amount <= 0 OR p_amount > 999999999999.99 OR p_amount <> round(p_amount,2) OR
      p_memo IS NULL OR char_length(trim(p_memo)) NOT BETWEEN 2 AND 300 OR p_reference IS NULL THEN
    RAISE EXCEPTION 'Invalid expense details' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ledger_account WHERE business_unit_id = p_bu AND code = p_account AND account_type = 'expense')
     OR NOT EXISTS (SELECT 1 FROM ledger_account WHERE business_unit_id = p_bu AND code = p_payment AND account_type = 'asset') THEN
    RAISE EXCEPTION 'Expense or payment account is unavailable' USING ERRCODE = '23514';
  END IF;
  v_period := fin.open_period(p_bu, p_date);
  SELECT status INTO v_status FROM fiscal_period WHERE id = v_period FOR UPDATE;
  IF v_status <> 'open' THEN RAISE EXCEPTION 'The accounting period is closed' USING ERRCODE = '23514'; END IF;
  v_id := fin.post_entry(p_bu, p_date, 'manual_expense', p_reference::text, trim(p_memo),
    jsonb_build_array(jsonb_build_object('code', p_account, 'debit', p_amount),
                      jsonb_build_object('code', p_payment, 'credit', p_amount)));
  PERFORM sec.audit_event('expense_recorded', 'journal_entry', v_id::text, p_bu,
    jsonb_build_object('date', p_date, 'amount', p_amount, 'account', p_account, 'payment', p_payment, 'reference', p_reference));
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION fin.ensure_operating_expenses(uuid), fin.business_unit_expense_chart(),
  fin.record_expense(uuid,date,text,text,numeric,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION fin.record_expense(uuid,date,text,text,numeric,text,uuid) TO giddy_app;
