-- Johnson's request (14 Dec 2026): the person who sends a general message (announcement) can see who has read it
-- and who has not yet. Nobody else can: msg_read stays visible only to its own user (row-level security), and the
-- list below comes from a SECURITY DEFINER function that refuses anyone but the announcement's author.

-- When each person first opened a conversation. last_read_at moves on every visit; this one never changes.
ALTER TABLE msg_read ADD COLUMN first_read_at timestamptz NOT NULL DEFAULT now();
UPDATE msg_read SET first_read_at = last_read_at;

-- Everyone the announcement went to (active staff in the tenant other than the author), with the time they first
-- read it, or NULL if they have not opened it yet.
CREATE OR REPLACE FUNCTION msg.read_receipts(p_thread uuid)
 RETURNS TABLE(user_id uuid, full_name text, read_at timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := msg.require_user();
  v_thread msg_thread;
BEGIN
  SELECT * INTO v_thread FROM msg_thread WHERE id = p_thread AND tenant_id = sec.current_tenant_id();
  IF NOT FOUND OR NOT msg.can_read_thread(p_thread) THEN
    RAISE EXCEPTION 'conversation not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_thread.kind <> 'general' OR v_thread.created_by <> v_user THEN
    RAISE EXCEPTION 'Only the person who sent this general message can see who has read it' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT u.id, u.full_name::text, r.first_read_at
      FROM app_user u
      LEFT JOIN msg_read r ON r.thread_id = p_thread AND r.user_id = u.id
     WHERE u.tenant_id = v_thread.tenant_id AND u.is_active AND NOT u.is_system AND u.id <> v_user
     ORDER BY r.first_read_at NULLS LAST, u.full_name;
END $function$
;

REVOKE EXECUTE ON FUNCTION msg.read_receipts(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION msg.read_receipts(uuid) TO giddy_app;
