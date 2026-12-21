-- Johnson's decision (9 Dec 2026): an IT admin (users.manage) may change ANY account's sign-in details,
-- the Owner's included. sec.app_user_guard already allowed it (015), but setting a new temporary password
-- also signs the person out, and sec.revoke_user_sessions still refused that for protected accounts, so the
-- reset failed with "this account is protected". Signing out now follows the same rule as the password.
CREATE OR REPLACE FUNCTION sec.revoke_user_sessions(p_user uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT sec.has_perm('users.manage') THEN
    RAISE EXCEPTION 'missing permission users.manage' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE app_session SET revoked_at = now()
   WHERE user_id = p_user AND tenant_id = sec.current_tenant_id() AND revoked_at IS NULL;
END $$;
