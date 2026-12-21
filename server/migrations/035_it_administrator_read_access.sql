-- IT Administrator is an organisation-wide Viewer of all business data.
-- Existing user administration/switch permissions stay intact; no new write permissions.
CREATE FUNCTION sec.is_it_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM user_role_assignment a JOIN role r ON r.id=a.role_id
    WHERE a.user_id=sec.current_user_id() AND a.tenant_id=sec.current_tenant_id()
      AND a.status='active' AND a.business_unit_id IS NULL
      AND r.tenant_id IS NULL AND r.code='IT_ADMIN')
$$;
REVOKE ALL ON FUNCTION sec.is_it_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sec.is_it_admin() TO giddy_app;

UPDATE role
SET partnership_visibility='read', description='Tenant-wide viewing of all business units and modules, including partnership and sensitive records; existing IT administration rights.'
WHERE tenant_id IS NULL AND code='IT_ADMIN';

INSERT INTO role_permission(role_id,permission_code)
SELECT r.id,p.code FROM role r CROSS JOIN permission p
WHERE r.tenant_id IS NULL AND r.code='IT_ADMIN'
  AND (p.access='read' OR (p.data_class IS NULL AND p.is_read_only))
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION sec.has_perm(p_code text, p_bu uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
    FROM user_role_assignment a
    JOIN role r             ON r.id = a.role_id
    JOIN role_permission rp ON rp.role_id = r.id AND rp.permission_code = p_code
    JOIN permission p       ON p.code = rp.permission_code
    LEFT JOIN business_unit bu ON bu.id = p_bu AND bu.tenant_id = a.tenant_id
    WHERE a.user_id = sec.current_user_id()
      AND a.tenant_id = sec.current_tenant_id()
      AND a.status = 'active'
      AND (
        (p_bu IS NULL AND a.business_unit_id IS NULL)
        OR (p_bu IS NOT NULL AND a.business_unit_id = p_bu)
        OR (p_bu IS NOT NULL AND a.business_unit_id IS NULL
            AND (bu.management_model = 'owner'
                 OR (r.partnership_visibility = 'read' AND (p.is_read_only OR (r.tenant_id IS NULL AND r.code='IT_ADMIN' AND p.access='read')))))))
$$;


-- New modules declare read access using permission.access='read' or is_read_only=true.
-- Grant those automatically, and refresh the materialised scope of existing IT users.
CREATE FUNCTION sec.it_admin_sync_read_permission() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE u uuid;
BEGIN
  IF NEW.access='read' OR (NEW.data_class IS NULL AND NEW.is_read_only) THEN
    INSERT INTO role_permission(role_id,permission_code)
      SELECT id,NEW.code FROM role WHERE tenant_id IS NULL AND code='IT_ADMIN'
      ON CONFLICT DO NOTHING;
  ELSIF TG_OP='UPDATE' THEN
    IF OLD.access='read' OR (OLD.data_class IS NULL AND OLD.is_read_only) THEN
      DELETE FROM role_permission rp USING role r
       WHERE rp.role_id=r.id AND r.tenant_id IS NULL AND r.code='IT_ADMIN' AND rp.permission_code=NEW.code;
    END IF;
  END IF;
  FOR u IN SELECT DISTINCT a.user_id FROM user_role_assignment a JOIN role r ON r.id=a.role_id
    WHERE a.status='active' AND r.tenant_id IS NULL AND r.code='IT_ADMIN'
  LOOP
    PERFORM sec.rebuild_user_scope(u);
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION sec.it_admin_sync_read_permission() FROM PUBLIC;
CREATE TRIGGER it_admin_sync_read_permission AFTER INSERT OR UPDATE OF access,is_read_only,data_class ON permission
FOR EACH ROW EXECUTE FUNCTION sec.it_admin_sync_read_permission();
SELECT sec.rebuild_tenant_scope(id) FROM tenant;

-- Hidden business units remain hidden from staff/guests; IT can inspect historical receipts.
DROP POLICY expense_receipt_read ON expense_receipt;
CREATE POLICY expense_receipt_read ON expense_receipt FOR SELECT TO giddy_app
USING (tenant_id=sec.current_tenant_id() AND EXISTS
 (SELECT 1 FROM journal_entry e JOIN business_unit bu ON bu.id=e.business_unit_id
  LEFT JOIN portal_unit_visibility pv ON pv.business_unit_id=bu.id
  WHERE e.id=expense_receipt.journal_entry_id AND e.tenant_id=expense_receipt.tenant_id
    AND e.source_doc_type='manual_expense' AND
    (sec.is_it_admin() OR (bu.is_active AND coalesce(pv.visible,bu.unit_type='content_studio')))));
