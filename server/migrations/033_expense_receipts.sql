-- Optional immutable receipt, stored in PostgreSQL so the normal backup includes it.
CREATE TABLE expense_receipt (
  journal_entry_id bigint PRIMARY KEY REFERENCES journal_entry(id),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  content_type text NOT NULL CHECK (content_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
  contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 5242880)
);
ALTER TABLE expense_receipt ENABLE ROW LEVEL SECURITY;
CREATE POLICY expense_receipt_read ON expense_receipt FOR SELECT TO giddy_app
USING (tenant_id=sec.current_tenant_id() AND EXISTS
 (SELECT 1 FROM journal_entry e JOIN business_unit bu ON bu.id=e.business_unit_id
  LEFT JOIN portal_unit_visibility pv ON pv.business_unit_id=bu.id
  WHERE e.id=expense_receipt.journal_entry_id AND e.tenant_id=expense_receipt.tenant_id
    AND e.source_doc_type='manual_expense' AND bu.is_active AND coalesce(pv.visible,bu.unit_type='content_studio')));
CREATE POLICY expense_receipt_insert ON expense_receipt FOR INSERT TO giddy_app
WITH CHECK (tenant_id=sec.current_tenant_id() AND EXISTS
 (SELECT 1 FROM journal_entry e WHERE e.id=expense_receipt.journal_entry_id
  AND e.tenant_id=expense_receipt.tenant_id AND e.source_doc_type='manual_expense'
  AND e.posted_by=sec.current_user_id() AND
  (sec.has_perm('expenses.record',e.business_unit_id) OR
   (sec.has_scope(e.business_unit_id,'FIN',true) AND sec.has_scope(e.business_unit_id,'CFG',true)))));
GRANT SELECT, INSERT ON expense_receipt TO giddy_app;
