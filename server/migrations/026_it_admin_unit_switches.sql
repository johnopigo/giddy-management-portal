-- 026 The IT Administrator may also switch businesses on and off (Johnson, 20 Dec 2026), alongside the
-- System Owner: both the "In the portal" switch and the "Online booking" switch on the Organisation page.
-- The IT Administrator still sees no business data. Online booking of a partnership-managed unit (the Spa)
-- stays with that unit's own team, as before; IT and the Owner switch it on or off only in the portal.

-- Who may use the on/off switches: an active System Owner or IT Administrator in this tenant.
CREATE FUNCTION sec.can_switch_units() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM user_role_assignment a JOIN role r ON r.id = a.role_id
     WHERE a.user_id = sec.current_user_id() AND a.tenant_id = sec.current_tenant_id()
       AND a.status = 'active' AND r.code IN ('SYSTEM_OWNER', 'IT_ADMIN'))
$$;

DROP POLICY portal_visibility_owner_write ON portal_unit_visibility;
CREATE POLICY portal_visibility_switch_write ON portal_unit_visibility FOR ALL TO PUBLIC
  USING (tenant_id = sec.current_tenant_id() AND sec.can_switch_units())
  WITH CHECK (tenant_id = sec.current_tenant_id() AND sec.can_switch_units());

-- Whether a unit takes online bookings. Not business data (the public booking page shows the same).
CREATE FUNCTION sec.unit_online_enabled(p_bu uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT s.value = 'true'::jsonb FROM business_unit_setting s
                    WHERE s.business_unit_id = p_bu AND s.tenant_id = sec.current_tenant_id()
                      AND s.key = 'online.enabled'), false)
$$;

-- Who may change a unit's online booking switch: anyone with configuration write in the unit (as before),
-- or the IT Administrator for an owner-managed unit.
CREATE FUNCTION sec.can_set_unit_online(p_bu uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT sec.has_scope(p_bu, 'CFG', true) OR EXISTS (
    SELECT 1 FROM business_unit bu
      JOIN user_role_assignment a ON a.tenant_id = bu.tenant_id AND a.user_id = sec.current_user_id() AND a.status = 'active'
      JOIN role r ON r.id = a.role_id AND r.code = 'IT_ADMIN'
     WHERE bu.id = p_bu AND bu.tenant_id = sec.current_tenant_id() AND bu.management_model = 'owner')
$$;

CREATE FUNCTION sec.set_unit_online(p_bu uuid, p_on boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT sec.can_set_unit_online(p_bu) THEN
    RAISE EXCEPTION 'You are not authorised to change online booking for this unit' USING ERRCODE = '42501';
  END IF;
  INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
  VALUES (sec.current_tenant_id(), p_bu, 'online.enabled', to_jsonb(p_on))
  ON CONFLICT (business_unit_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
  PERFORM sec.audit_event('online_booking_changed', 'business_unit', p_bu::text, p_bu, jsonb_build_object('enabled', p_on));
  RETURN p_on;
END $$;

REVOKE EXECUTE ON FUNCTION sec.can_switch_units(), sec.unit_online_enabled(uuid), sec.can_set_unit_online(uuid),
  sec.set_unit_online(uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sec.can_switch_units(), sec.unit_online_enabled(uuid), sec.can_set_unit_online(uuid),
  sec.set_unit_online(uuid, boolean) TO giddy_app;
