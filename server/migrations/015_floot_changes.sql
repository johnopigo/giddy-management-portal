-- Changes made while the portal ran on Floot (Nov-Dec 2026), brought back so a new install matches the live database:
--   * message board (msg_* tables, msg schema functions, 5-minute editing, attachments)
--   * sign-in by email or username (app_user.username)
--   * IT admin may change any account's sign-in details (sec.app_user_guard)
--   * portal_unit_visibility (which units show in the portal)
-- Role checks accept both a giddy_app login (this server) and SET ROLE giddy_app (how Floot connected).
-- On a database restored from Floot this migration is already in place and is only recorded, not run (ops/import-floot.sh).

CREATE SCHEMA IF NOT EXISTS msg;

CREATE TABLE msg_thread (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  tenant_id uuid NOT NULL,
  kind text NOT NULL,
  subject text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  last_message_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT msg_thread_pkey PRIMARY KEY (id),
  CONSTRAINT msg_thread_created_by_fkey FOREIGN KEY (created_by) REFERENCES app_user(id),
  CONSTRAINT msg_thread_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenant(id),
  CONSTRAINT msg_thread_kind_check CHECK ((kind = ANY (ARRAY['general'::text, 'direct'::text]))),
  CONSTRAINT msg_thread_subject_check CHECK ((((char_length(subject) >= 1) AND (char_length(subject) <= 120)) AND (subject !~ '[\x00-\x08\x0B-\x1F\x7F]'::text)))
);
CREATE TABLE msg_participant (
  thread_id uuid NOT NULL,
  user_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  CONSTRAINT msg_participant_pkey PRIMARY KEY (thread_id, user_id),
  CONSTRAINT msg_participant_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenant(id),
  CONSTRAINT msg_participant_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES msg_thread(id) ON DELETE CASCADE,
  CONSTRAINT msg_participant_user_id_fkey FOREIGN KEY (user_id) REFERENCES app_user(id)
);
CREATE TABLE msg_message (
  id bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  tenant_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  deleted_at timestamp with time zone,
  deleted_by uuid,
  edited_at timestamp with time zone,
  CONSTRAINT msg_message_pkey PRIMARY KEY (id),
  CONSTRAINT msg_message_author_id_fkey FOREIGN KEY (author_id) REFERENCES app_user(id),
  CONSTRAINT msg_message_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES app_user(id),
  CONSTRAINT msg_message_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenant(id),
  CONSTRAINT msg_message_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES msg_thread(id) ON DELETE CASCADE,
  CONSTRAINT msg_message_body_check CHECK ((((char_length(body) >= 1) AND (char_length(body) <= 4000)) AND (body !~ '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'::text)))
);
CREATE TABLE msg_attachment (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  tenant_id uuid NOT NULL,
  uploader_id uuid NOT NULL,
  message_id bigint,
  file_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes integer NOT NULL,
  status text DEFAULT 'pending'::text NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT msg_attachment_pkey PRIMARY KEY (id),
  CONSTRAINT msg_attachment_message_id_fkey FOREIGN KEY (message_id) REFERENCES msg_message(id) ON DELETE CASCADE,
  CONSTRAINT msg_attachment_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenant(id),
  CONSTRAINT msg_attachment_uploader_id_fkey FOREIGN KEY (uploader_id) REFERENCES app_user(id),
  CONSTRAINT msg_attachment_content_type_check CHECK ((content_type = ANY (ARRAY['image/jpeg'::text, 'image/png'::text, 'image/gif'::text, 'image/webp'::text, 'application/pdf'::text, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'::text, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'::text, 'application/vnd.openxmlformats-officedocument.presentationml.presentation'::text, 'text/plain'::text, 'text/csv'::text]))),
  CONSTRAINT msg_attachment_file_name_check CHECK ((((char_length(file_name) >= 1) AND (char_length(file_name) <= 120)) AND (file_name ~ '^[A-Za-z0-9][A-Za-z0-9 ._()-]*\.[a-z0-9]{2,5}$'::text))),
  CONSTRAINT msg_attachment_size_bytes_check CHECK (((size_bytes >= 1) AND (size_bytes <= 10485760))),
  CONSTRAINT msg_attachment_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'ready'::text])))
);
CREATE TABLE msg_read (
  thread_id uuid NOT NULL,
  user_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  last_read_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT msg_read_pkey PRIMARY KEY (thread_id, user_id),
  CONSTRAINT msg_read_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenant(id),
  CONSTRAINT msg_read_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES msg_thread(id) ON DELETE CASCADE,
  CONSTRAINT msg_read_user_id_fkey FOREIGN KEY (user_id) REFERENCES app_user(id)
);
CREATE TABLE portal_unit_visibility (
  business_unit_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  visible boolean DEFAULT false NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT portal_unit_visibility_pkey PRIMARY KEY (business_unit_id),
  CONSTRAINT portal_unit_visibility_business_unit_id_fkey FOREIGN KEY (business_unit_id) REFERENCES business_unit(id) ON DELETE CASCADE,
  CONSTRAINT portal_unit_visibility_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES tenant(id)
);

ALTER TABLE app_user ADD COLUMN username citext;
ALTER TABLE app_user ADD CONSTRAINT app_user_username_format CHECK (((username IS NULL) OR (username ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,39}$'::citext)));

CREATE INDEX msg_message_thread ON public.msg_message USING btree (thread_id, id);
CREATE INDEX msg_thread_tenant_last ON public.msg_thread USING btree (tenant_id, last_message_at DESC);
CREATE INDEX msg_participant_user ON public.msg_participant USING btree (user_id);
CREATE INDEX msg_message_author_time ON public.msg_message USING btree (author_id, created_at DESC);
CREATE INDEX msg_attachment_message ON public.msg_attachment USING btree (message_id);
CREATE UNIQUE INDEX app_user_username_key ON public.app_user USING btree (username) WHERE (username IS NOT NULL);
CREATE INDEX msg_attachment_uploader_time ON public.msg_attachment USING btree (uploader_id, created_at DESC);

-- Functions
-- msg.add_message(uuid,uuid,text,uuid[])
CREATE OR REPLACE FUNCTION msg.add_message(p_thread uuid, p_user uuid, p_body text, p_attachments uuid[])
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_id bigint;
BEGIN
  INSERT INTO msg_message (tenant_id, thread_id, author_id, body)
  VALUES (sec.current_tenant_id(), p_thread, p_user, p_body) RETURNING id INTO v_id;
  PERFORM msg.attach(v_id, p_user, p_attachments);
  UPDATE msg_thread SET last_message_at = now() WHERE id = p_thread;
  INSERT INTO msg_read (thread_id, user_id, tenant_id, last_read_at) VALUES (p_thread, p_user, sec.current_tenant_id(), now())
  ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_at = now();
  RETURN v_id;
END $function$
;

-- msg.attach(bigint,uuid,uuid[])
CREATE OR REPLACE FUNCTION msg.attach(p_message bigint, p_user uuid, p_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n int;
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN; END IF;
  IF cardinality(p_ids) > 5 THEN RAISE EXCEPTION 'A message can have at most 5 attachments' USING ERRCODE = '23514'; END IF;
  UPDATE msg_attachment SET message_id = p_message
   WHERE id = ANY (p_ids) AND uploader_id = p_user AND message_id IS NULL AND status = 'ready'
     AND tenant_id = sec.current_tenant_id();
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> (SELECT count(DISTINCT x) FROM unnest(p_ids) x) THEN
    RAISE EXCEPTION 'An attachment is missing or was not checked. Please attach it again' USING ERRCODE = '23514';
  END IF;
END $function$
;

-- msg.attachment_begin(text,text,integer)
CREATE OR REPLACE FUNCTION msg.attachment_begin(p_file_name text, p_content_type text, p_size integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_user uuid := msg.require_user(); v_id uuid;
BEGIN
  IF (SELECT count(*) FROM msg_attachment WHERE uploader_id = v_user AND created_at > now() - interval '1 hour') >= 30 THEN
    RAISE EXCEPTION 'You have uploaded the most files allowed in an hour. Please try again later' USING ERRCODE = 'GD409';
  END IF;
  INSERT INTO msg_attachment (tenant_id, uploader_id, file_name, content_type, size_bytes)
  VALUES (sec.current_tenant_id(), v_user, p_file_name, p_content_type, p_size) RETURNING id INTO v_id;
  RETURN v_id;
END $function$
;

-- msg.attachment_discard(uuid)
CREATE OR REPLACE FUNCTION msg.attachment_discard(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_user uuid := msg.require_user();
BEGIN
  DELETE FROM msg_attachment WHERE id = p_id AND uploader_id = v_user AND message_id IS NULL AND tenant_id = sec.current_tenant_id();
END $function$
;

-- msg.attachment_ready(uuid,integer)
CREATE OR REPLACE FUNCTION msg.attachment_ready(p_id uuid, p_size integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_user uuid := msg.require_user();
BEGIN
  UPDATE msg_attachment SET status = 'ready', size_bytes = p_size
   WHERE id = p_id AND uploader_id = v_user AND status = 'pending' AND message_id IS NULL AND tenant_id = sec.current_tenant_id();
  IF NOT FOUND THEN RAISE EXCEPTION 'attachment not found' USING ERRCODE = 'P0002'; END IF;
END $function$
;

-- msg.can_read_thread(uuid)
CREATE OR REPLACE FUNCTION msg.can_read_thread(p_thread uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM msg_thread t WHERE t.id = p_thread AND t.tenant_id = sec.current_tenant_id()
                   AND (t.kind = 'general' OR EXISTS (SELECT 1 FROM msg_participant p WHERE p.thread_id = t.id AND p.user_id = sec.current_user_id())))
$function$
;

-- msg.check_rate(uuid)
CREATE OR REPLACE FUNCTION msg.check_rate(p_user uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF (SELECT count(*) FROM msg_message WHERE author_id = p_user AND created_at > now() - interval '1 minute') >= 20
     OR (SELECT count(*) FROM msg_message WHERE author_id = p_user AND created_at > now() - interval '1 day') >= 300 THEN
    RAISE EXCEPTION 'You are sending messages too quickly. Please wait a moment and try again' USING ERRCODE = 'GD409';
  END IF;
END $function$
;

-- msg.delete_message(bigint)
CREATE OR REPLACE FUNCTION msg.delete_message(p_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_user uuid := msg.require_user(); v_msg msg_message;
BEGIN
  SELECT * INTO v_msg FROM msg_message WHERE id = p_id AND tenant_id = sec.current_tenant_id() AND deleted_at IS NULL;
  IF NOT FOUND OR NOT msg.can_read_thread(v_msg.thread_id) THEN RAISE EXCEPTION 'message not found' USING ERRCODE = 'P0002'; END IF;
  IF v_msg.author_id <> v_user AND NOT msg.is_moderator(v_user) THEN
    RAISE EXCEPTION 'You can only remove your own messages' USING ERRCODE = '42501';
  END IF;
  UPDATE msg_message SET deleted_at = now(), deleted_by = v_user WHERE id = p_id;
  PERFORM sec.audit_event('message.delete', 'msg_message', p_id::text, NULL,
    jsonb_build_object('thread', v_msg.thread_id, 'author', v_msg.author_id, 'body', v_msg.body));
END $function$
;

-- msg.edit_message(bigint,text)
CREATE OR REPLACE FUNCTION msg.edit_message(p_id bigint, p_body text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_user uuid := msg.require_user(); v_msg msg_message;
BEGIN
  SELECT * INTO v_msg FROM msg_message WHERE id = p_id AND tenant_id = sec.current_tenant_id() AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT msg.can_read_thread(v_msg.thread_id) THEN RAISE EXCEPTION 'message not found' USING ERRCODE = 'P0002'; END IF;
  IF v_msg.author_id <> v_user THEN
    RAISE EXCEPTION 'You can only edit your own messages' USING ERRCODE = '42501';
  END IF;
  IF clock_timestamp() > v_msg.created_at + interval '5 minutes' THEN
    RAISE EXCEPTION 'Messages can only be edited within 5 minutes of sending' USING ERRCODE = 'GD409';
  END IF;
  IF p_body IS NULL OR length(btrim(p_body)) = 0 OR length(p_body) > 4000 THEN
    RAISE EXCEPTION 'Messages must be between 1 and 4,000 characters' USING ERRCODE = '22023';
  END IF;
  IF p_body = v_msg.body THEN RETURN; END IF;
  UPDATE msg_message SET body = p_body, edited_at = now() WHERE id = p_id;
  PERFORM sec.audit_event('message.edit', 'msg_message', p_id::text, NULL,
    jsonb_build_object('thread', v_msg.thread_id, 'before', v_msg.body, 'after', p_body));
END $function$
;

-- msg.is_manager(uuid)
CREATE OR REPLACE FUNCTION msg.is_manager(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM user_role_assignment a JOIN role r ON r.id = a.role_id
                  WHERE a.user_id = p_user AND a.status = 'active'
                    AND r.code IN ('SYSTEM_OWNER','IT_ADMIN','UNIT_MANAGER','GROUP_AUDITOR','BU_PARTNER'))
$function$
;

-- msg.is_moderator(uuid)
CREATE OR REPLACE FUNCTION msg.is_moderator(p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM user_role_assignment a JOIN role r ON r.id = a.role_id
                  WHERE a.user_id = p_user AND a.status = 'active' AND r.code IN ('SYSTEM_OWNER','IT_ADMIN'))
$function$
;

-- msg.mark_read(uuid)
CREATE OR REPLACE FUNCTION msg.mark_read(p_thread uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_user uuid := msg.require_user();
BEGIN
  IF NOT msg.can_read_thread(p_thread) THEN RETURN; END IF;
  INSERT INTO msg_read (thread_id, user_id, tenant_id, last_read_at) VALUES (p_thread, v_user, sec.current_tenant_id(), now())
  ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_at = now();
  UPDATE notification SET read_at = now() WHERE user_id = v_user AND kind = 'message' AND read_at IS NULL AND link = '/messages/' || p_thread;
END $function$
;

-- msg.recipients()
CREATE OR REPLACE FUNCTION msg.recipients()
 RETURNS TABLE(id uuid, full_name text, role_name text, is_manager boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT u.id, u.full_name,
         (SELECT string_agg(DISTINCT r.name, ', ') FROM user_role_assignment a JOIN role r ON r.id = a.role_id
           WHERE a.user_id = u.id AND a.status = 'active'),
         msg.is_manager(u.id)
    FROM app_user u
   WHERE u.tenant_id = sec.current_tenant_id() AND u.is_active AND NOT u.is_system AND u.id <> sec.current_user_id()
     AND (msg.is_manager(sec.current_user_id()) OR msg.is_manager(u.id))
   ORDER BY msg.is_manager(u.id) DESC, u.full_name
$function$
;

-- msg.reply(uuid,text,uuid[])
CREATE OR REPLACE FUNCTION msg.reply(p_thread uuid, p_body text, p_attachments uuid[])
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := msg.require_user();
  v_thread msg_thread;
  v_id bigint;
  v_name text := sec.user_name(v_user);
BEGIN
  IF NOT msg.can_read_thread(p_thread) THEN RAISE EXCEPTION 'conversation not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO v_thread FROM msg_thread WHERE id = p_thread;
  PERFORM msg.check_rate(v_user);
  v_id := msg.add_message(p_thread, v_user, p_body, p_attachments);
  IF v_thread.kind = 'direct' THEN
    PERFORM sec.notify_user(p.user_id, NULL, 'message', 'New reply from ' || v_name, v_thread.subject, '/messages/' || p_thread)
       FROM msg_participant p WHERE p.thread_id = p_thread AND p.user_id <> v_user;
  ELSE
    PERFORM sec.notify_user(v_thread.created_by, NULL, 'message', v_name || ' replied to your general message', v_thread.subject, '/messages/' || p_thread);
  END IF;
  RETURN v_id;
END $function$
;

-- msg.require_user()
CREATE OR REPLACE FUNCTION msg.require_user()
 RETURNS uuid
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v uuid := sec.current_user_id();
BEGIN
  IF v IS NULL OR NOT EXISTS (SELECT 1 FROM app_user WHERE id = v AND is_active AND NOT is_system AND tenant_id = sec.current_tenant_id()) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN v;
END $function$
;

-- msg.start_thread(text,text,text,uuid,uuid[])
CREATE OR REPLACE FUNCTION msg.start_thread(p_kind text, p_subject text, p_body text, p_recipient uuid, p_attachments uuid[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user uuid := msg.require_user();
  v_tenant uuid := sec.current_tenant_id();
  v_thread uuid;
  v_name text := sec.user_name(v_user);
BEGIN
  PERFORM msg.check_rate(v_user);
  IF p_kind = 'general' THEN
    IF NOT msg.is_manager(v_user) THEN
      RAISE EXCEPTION 'Only management can send a general message' USING ERRCODE = '42501';
    END IF;
    IF (SELECT count(*) FROM msg_thread WHERE created_by = v_user AND kind = 'general' AND created_at > now() - interval '1 day') >= 20 THEN
      RAISE EXCEPTION 'You have sent the most general messages allowed today' USING ERRCODE = 'GD409';
    END IF;
  ELSIF p_kind = 'direct' THEN
    IF p_recipient IS NULL OR NOT EXISTS (SELECT 1 FROM msg.recipients() r WHERE r.id = p_recipient) THEN
      RAISE EXCEPTION 'You cannot message that person privately' USING ERRCODE = '42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown message type' USING ERRCODE = '22P02';
  END IF;

  INSERT INTO msg_thread (tenant_id, kind, subject, created_by) VALUES (v_tenant, p_kind, p_subject, v_user) RETURNING id INTO v_thread;
  IF p_kind = 'direct' THEN
    INSERT INTO msg_participant (thread_id, user_id, tenant_id) VALUES (v_thread, v_user, v_tenant), (v_thread, p_recipient, v_tenant);
  END IF;
  PERFORM msg.add_message(v_thread, v_user, p_body, p_attachments);

  IF p_kind = 'general' THEN
    INSERT INTO notification (tenant_id, user_id, kind, title, body, link)
    SELECT v_tenant, u.id, 'message', 'General message from ' || v_name, p_subject, '/messages/' || v_thread
      FROM app_user u WHERE u.tenant_id = v_tenant AND u.is_active AND NOT u.is_system AND u.id <> v_user;
  ELSE
    PERFORM sec.notify_user(p_recipient, NULL, 'message', 'Private message from ' || v_name, p_subject, '/messages/' || v_thread);
  END IF;
  PERFORM sec.audit_event('message.thread_start', 'msg_thread', v_thread::text, NULL,
    jsonb_build_object('kind', p_kind, 'subject', p_subject, 'recipient', p_recipient));
  RETURN v_thread;
END $function$
;

-- sec.app_user_guard()
CREATE OR REPLACE FUNCTION sec.app_user_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF sec.current_user_id() IS NOT NULL AND NEW.id <> sec.current_user_id() AND sec.is_protected_user(NEW.id) THEN
    IF (NEW.password_hash, NEW.email, NEW.username) IS DISTINCT FROM (OLD.password_hash, OLD.email, OLD.username)
       AND NOT (sec.has_perm('users.manage') OR sec.has_perm('roles.assign_restricted')) THEN
      RAISE EXCEPTION 'only an IT admin or the system owner can change this account''s sign-in details'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.is_active IS DISTINCT FROM OLD.is_active AND NOT sec.has_perm('roles.assign_restricted') THEN
      RAISE EXCEPTION 'this account is protected; only the system owner can deactivate it'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END $function$
;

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

-- sec.auth_lookup(text)
CREATE OR REPLACE FUNCTION sec.auth_lookup(p_email text)
 RETURNS TABLE(user_id uuid, tenant_id uuid, password_hash text, is_active boolean, lockout_until timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT u.id, u.tenant_id, u.password_hash, u.is_active AND t.status = 'active', u.lockout_until
  FROM app_user u JOIN tenant t ON t.id = u.tenant_id
  WHERE (u.email = p_email::citext OR u.username = p_email::citext) AND NOT u.is_system
$function$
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

ALTER TABLE msg_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE msg_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE msg_participant ENABLE ROW LEVEL SECURITY;
ALTER TABLE msg_read ENABLE ROW LEVEL SECURITY;
ALTER TABLE msg_thread ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal_unit_visibility ENABLE ROW LEVEL SECURITY;
CREATE POLICY msg_attachment_read ON msg_attachment AS PERMISSIVE FOR SELECT TO PUBLIC
  USING (((tenant_id = sec.current_tenant_id()) AND (((message_id IS NULL) AND (uploader_id = sec.current_user_id())) OR (EXISTS ( SELECT 1
   FROM msg_message m
  WHERE ((m.id = msg_attachment.message_id) AND (m.deleted_at IS NULL) AND msg.can_read_thread(m.thread_id)))))));
CREATE POLICY msg_message_read ON msg_message AS PERMISSIVE FOR SELECT TO PUBLIC
  USING (((tenant_id = sec.current_tenant_id()) AND msg.can_read_thread(thread_id)));
CREATE POLICY msg_participant_read ON msg_participant AS PERMISSIVE FOR SELECT TO PUBLIC
  USING (((tenant_id = sec.current_tenant_id()) AND msg.can_read_thread(thread_id)));
CREATE POLICY msg_read_own ON msg_read AS PERMISSIVE FOR SELECT TO PUBLIC
  USING ((user_id = sec.current_user_id()));
CREATE POLICY msg_thread_read ON msg_thread AS PERMISSIVE FOR SELECT TO PUBLIC
  USING (((tenant_id = sec.current_tenant_id()) AND msg.can_read_thread(id)));
CREATE POLICY portal_visibility_owner_write ON portal_unit_visibility AS PERMISSIVE FOR ALL TO PUBLIC
  USING (((tenant_id = sec.current_tenant_id()) AND (EXISTS ( SELECT 1
   FROM (user_role_assignment a
     JOIN role r ON ((r.id = a.role_id)))
  WHERE ((a.user_id = sec.current_user_id()) AND (a.status = 'active'::assignment_status) AND (r.code = 'SYSTEM_OWNER'::text))))))
  WITH CHECK (((tenant_id = sec.current_tenant_id()) AND (EXISTS ( SELECT 1
   FROM (user_role_assignment a
     JOIN role r ON ((r.id = a.role_id)))
  WHERE ((a.user_id = sec.current_user_id()) AND (a.status = 'active'::assignment_status) AND (r.code = 'SYSTEM_OWNER'::text))))));
CREATE POLICY portal_visibility_read ON portal_unit_visibility AS PERMISSIVE FOR SELECT TO PUBLIC
  USING ((tenant_id = sec.current_tenant_id()));

-- Privileges for the API role
GRANT USAGE ON SCHEMA msg TO giddy_app;
REVOKE EXECUTE ON FUNCTION msg.add_message(uuid,uuid,text,uuid[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.attach(bigint,uuid,uuid[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.attachment_begin(text,text,integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.attachment_discard(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.attachment_ready(uuid,integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.can_read_thread(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.check_rate(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.delete_message(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.edit_message(bigint,text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.is_manager(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.is_moderator(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.mark_read(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.recipients() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.reply(uuid,text,uuid[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.require_user() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION msg.start_thread(text,text,text,uuid,uuid[]) FROM PUBLIC;
GRANT SELECT ON msg_attachment TO giddy_app;
GRANT SELECT ON msg_message TO giddy_app;
GRANT SELECT ON msg_participant TO giddy_app;
GRANT SELECT ON msg_read TO giddy_app;
GRANT SELECT ON msg_thread TO giddy_app;
GRANT SELECT ON portal_unit_visibility TO giddy_app;
GRANT UPDATE ON portal_unit_visibility TO giddy_app;
GRANT INSERT (username) ON app_user TO giddy_app;
GRANT SELECT (username) ON app_user TO giddy_app;
GRANT UPDATE (username) ON app_user TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.attachment_begin(text,text,integer) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.attachment_discard(uuid) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.attachment_ready(uuid,integer) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.can_read_thread(uuid) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.delete_message(bigint) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.edit_message(bigint,text) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.is_manager(uuid) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.is_moderator(uuid) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.mark_read(uuid) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.recipients() TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.reply(uuid,text,uuid[]) TO giddy_app;
GRANT EXECUTE ON FUNCTION msg.start_thread(text,text,text,uuid,uuid[]) TO giddy_app;
