-- Run by ops/import-floot.sh after restoring the Floot database.
-- On Floot the API used SET ROLE giddy_app, so two guards were changed to check current_setting('role').
-- Here the API signs in as giddy_app, so the guards check both. Same bodies as in 015_floot_changes.sql.

-- sec.assignment_before_insert()
CREATE OR REPLACE FUNCTION sec.assignment_before_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_role  role%ROWTYPE;
  v_model management_model;
  v_needs_partner_approval boolean;
BEGIN
  SELECT * INTO v_role FROM role WHERE id = NEW.role_id;
  IF v_role.tenant_id IS NOT NULL AND v_role.tenant_id <> NEW.tenant_id THEN
    RAISE EXCEPTION 'role belongs to another tenant' USING ERRCODE = 'check_violation';
  END IF;
  IF (v_role.scope_level = 'tenant' AND (NEW.business_unit_id IS NOT NULL OR NEW.branch_id IS NOT NULL OR NEW.department_id IS NOT NULL))
     OR (v_role.scope_level IN ('business_unit', 'self') AND (NEW.business_unit_id IS NULL OR NEW.branch_id IS NOT NULL OR NEW.department_id IS NOT NULL))
     OR (v_role.scope_level = 'branch' AND (NEW.business_unit_id IS NULL OR NEW.branch_id IS NULL OR NEW.department_id IS NOT NULL))
     OR (v_role.scope_level = 'department' AND (NEW.business_unit_id IS NULL OR NEW.department_id IS NULL)) THEN
    RAISE EXCEPTION 'scope does not match role scope level %', v_role.scope_level USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.business_unit_id IS NOT NULL THEN
    SELECT management_model INTO v_model FROM business_unit WHERE id = NEW.business_unit_id;
  END IF;
  IF v_role.partnership_only AND v_model IS DISTINCT FROM 'partnership' THEN
    RAISE EXCEPTION 'role % may only be assigned in a partnership-managed unit', v_role.code USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.requested_by IS NULL THEN
    IF (session_user = 'giddy_app' OR current_setting('role') = 'giddy_app') AND NOT coalesce((SELECT is_system FROM app_user WHERE id = NEW.user_id), false) THEN
      RAISE EXCEPTION 'requested_by is required' USING ERRCODE = 'check_violation';
    END IF;
    NEW.status := 'active';
    RETURN NEW;
  END IF;

  IF NEW.requested_by IS DISTINCT FROM sec.current_user_id() THEN
    RAISE EXCEPTION 'requested_by must be the current user' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_role.is_restricted THEN
    IF NOT sec.has_perm('roles.assign_restricted') THEN
      RAISE EXCEPTION 'role % can only be assigned by the system owner', v_role.code USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF NOT sec.has_perm('roles.assign') THEN
    RAISE EXCEPTION 'missing permission roles.assign' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT EXISTS (SELECT 1 FROM role_permission rp JOIN permission p ON p.code = rp.permission_code
                 WHERE rp.role_id = NEW.role_id AND p.data_class IN ('FIN', 'CFG'))
    INTO v_needs_partner_approval;
  v_needs_partner_approval := v_needs_partner_approval AND v_model = 'partnership' AND NOT v_role.is_restricted;
  NEW.status       := CASE WHEN v_needs_partner_approval THEN 'pending_approval' ELSE 'active' END;
  NEW.requested_at := now();
  NEW.decided_by   := NULL;
  NEW.decided_at   := NULL;
  NEW.revoked_by   := NULL;
  NEW.revoked_at   := NULL;
  RETURN NEW;
END $function$
;
-- sec.system_user_guard()
CREATE OR REPLACE FUNCTION sec.system_user_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.is_system AND (session_user = 'giddy_app' OR current_setting('role') = 'giddy_app') THEN
    RAISE EXCEPTION 'system accounts are created by the platform' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.is_system OR NEW.is_system) AND (session_user = 'giddy_app' OR current_setting('role') = 'giddy_app') THEN
    RAISE EXCEPTION 'system accounts cannot be changed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $function$
;
