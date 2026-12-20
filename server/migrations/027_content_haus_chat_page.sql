-- =====================================================================
-- 027 ORÄ Content Haus chat page (/chat)
--
--   Ads on TikTok, Facebook, Instagram and other social media link to /chat?from=<platform>. The
--   page shows Content Haus and a "Chat with us on WhatsApp" button that opens a chat with the
--   studio's WhatsApp number, with a message that names the platform. Staff agree the details on
--   WhatsApp, then send the booking page link (/studio).
--
--   chat.whatsapp   the studio's WhatsApp number, a setting managers edit on the Pricelist.
--   chat_tap        how many times the WhatsApp button was tapped, per day and per platform. No
--                   names, phones or addresses are kept: only the count.
-- =====================================================================

INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
SELECT bu.tenant_id, bu.id, 'chat.whatsapp', to_jsonb('+2349100064877'::text)
  FROM business_unit bu
 WHERE bu.unit_type = 'content_studio'
ON CONFLICT (business_unit_id, key) DO NOTHING;

CREATE TABLE chat_tap (
  tenant_id         uuid NOT NULL,
  business_unit_id  uuid NOT NULL,
  day               date NOT NULL,
  source            text NOT NULL CHECK (source ~ '^[a-z][a-z0-9_-]{0,29}$'),
  taps              integer NOT NULL DEFAULT 0 CHECK (taps >= 0),
  PRIMARY KEY (business_unit_id, day, source),
  FOREIGN KEY (business_unit_id, tenant_id) REFERENCES business_unit(id, tenant_id)
);

ALTER TABLE chat_tap ENABLE ROW LEVEL SECURITY;
-- Read like the unit's settings (managers and the desk that see the Pricelist); nobody writes directly.
CREATE POLICY chat_tap_read ON chat_tap FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'CFG'));
GRANT SELECT ON chat_tap TO giddy_app;

-- Counts one tap on the WhatsApp button. Only the public pages' system account can call it, and
-- only for an active studio of its own tenant. The day is the studio's local day.
CREATE FUNCTION web.chat_tap(p_bu uuid, p_source text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE bu business_unit%ROWTYPE;
BEGIN
  PERFORM web.require_agent();
  SELECT * INTO bu FROM business_unit
   WHERE id = p_bu AND tenant_id = sec.current_tenant_id() AND is_active AND unit_type = 'content_studio';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'studio not found' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO chat_tap (tenant_id, business_unit_id, day, source, taps)
  VALUES (bu.tenant_id, bu.id, (now() AT TIME ZONE bu.time_zone)::date, p_source, 1)
  ON CONFLICT (business_unit_id, day, source) DO UPDATE SET taps = chat_tap.taps + 1;
END $$;

REVOKE ALL ON FUNCTION web.chat_tap(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION web.chat_tap(uuid, text) TO giddy_app;
