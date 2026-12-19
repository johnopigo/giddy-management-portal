-- =====================================================================
-- 020 ORÄ Content Haus public booking page
--
--   Sets       the real sets and their early-bird promo prices (valid to 31 Dec 2026), each
--              with a photo and an accent colour for the public page. The Duo is one set with
--              two sides: one side ₦15,000 or both sides ₦25,000 per session, sold as two
--              services on the same set, so two customers can never hold its two sides in the
--              same hour. Sessions are 60 minutes, 9am to 8pm.
--   Online     a customer books one or more sets (several sessions in a row, several sets) on
--              the public page; the booking is a Content Haus sale (source 'online'), so the
--              staff point of sale sees it at once and takes the balance at the studio. A 75%
--              deposit is paid through Paystack within the hold time; unpaid holds are released.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Photos and accent colours for the public page
-- ---------------------------------------------------------------------
ALTER TABLE bookable_service
  ADD COLUMN photo_url text CHECK (photo_url IS NULL OR photo_url ~ '^(/[A-Za-z0-9_./-]+|https://[^\s"''<>]+)$'),
  ADD COLUMN accent    text CHECK (accent IS NULL OR accent ~ '^#[0-9A-Fa-f]{6}$');
GRANT UPDATE (photo_url, accent) ON bookable_service TO giddy_app;

-- ---------------------------------------------------------------------
-- Online sales: hold, deposit and the customer's private link
-- ---------------------------------------------------------------------
ALTER TABLE studio_sale
  ADD COLUMN hold_expires_at   timestamptz,
  ADD COLUMN deposit_due       numeric(14, 2) NOT NULL DEFAULT 0 CHECK (deposit_due >= 0),
  ADD COLUMN manage_token_hash bytea UNIQUE,
  ADD COLUMN online_ip         inet;
CREATE INDEX studio_sale_holds ON studio_sale (tenant_id, hold_expires_at) WHERE hold_expires_at IS NOT NULL;

-- ---------------------------------------------------------------------
-- The pricelist seed: the real sets (replaces the placeholder backgrounds BG1–BG6 in place,
-- so earlier sales keep their history), the 75% online deposit, the promo date and 9am–8pm.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ch.seed_pricelist(p_bu uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  bu    business_unit%ROWTYPE;
  st    record;
  v_svc uuid;
  v_res uuid;
BEGIN
  SELECT * INTO bu FROM business_unit WHERE id = p_bu AND unit_type = 'content_studio';
  IF NOT FOUND THEN RETURN; END IF;

  FOR st IN SELECT * FROM (VALUES
      (1, 'RUSSET', 'BG1', 'The Russet', 'The Russet', 25000::numeric,
       'Warm terracotta panelling, cognac velvet and glowing brass sconces: a deep, cinematic mood for portraits, editorial and vintage looks.',
       '/content-haus/sets/russet.jpg', '#9a3f2f'),
      (2, 'MOSS', 'BG2', 'The Moss', 'The Moss', 20000,
       'Moss-green velvet curves against textured cream plaster: organic, playful and made for fashion, campaigns and relaxed luxury.',
       '/content-haus/sets/moss.jpg', '#56632f'),
      (3, 'DUSK', 'BG3', 'Dusk', 'Dusk', 25000,
       'Cocoa-taupe panelling, soft twilight sconces and golden pampas: quiet luxury for refined portraits and slow storytelling.',
       '/content-haus/sets/dusk.jpg', '#6a4f4c'),
      (4, 'HALO', 'BG4', 'Halo', 'Halo', 25000,
       'A backlit golden ring on warm limestone plaster: dreamy and glowing, made for beauty, luxury fashion and intimate portraits.',
       '/content-haus/sets/halo.jpg', '#a57a35'),
      (5, 'IVORY', 'BG5', 'The Ivory', 'The Ivory', 20000,
       'Three sculpted ivory arches in calm symmetry: bright, clean and ideal for bridal, fashion, lifestyle and product shots.',
       '/content-haus/sets/ivory.jpg', '#8a7653'),
      (6, 'NOOK', 'BG6', 'The Nook', 'The Nook', 20000,
       'An organic ivory alcove with glowing niches and curated ceramics: whimsical, tactile and made for lifestyle storytelling.',
       '/content-haus/sets/nook.jpg', '#9a7448'),
      (7, 'DUO2', NULL, 'Duo', 'Duo · Both sides', 25000,
       'One set, two moods side by side. Take one side, or both and move between them. Only one customer uses the Duo each session.',
       '/content-haus/sets/duo.jpg', '#7d7a5f'),
      (8, 'DUO1', NULL, 'Duo', 'Duo · One side', 15000,
       'One set, two moods side by side. Take one side, or both and move between them. Only one customer uses the Duo each session.',
       '/content-haus/sets/duo.jpg', '#7d7a5f'),
      (9, 'BACKDROP1', NULL, 'Backdrop', 'Backdrop', 20000,
       'A seamless colour backdrop for clean portraits, products and full-length looks.',
       '/content-haus/sets/backdrop.jpg', '#a0703d')
    ) AS t(n, code, legacy, resource_name, name, price, descr, photo, accent) LOOP
    SELECT id INTO v_svc FROM bookable_service
     WHERE business_unit_id = bu.id AND (code = st.code OR (st.legacy IS NOT NULL AND code = st.legacy))
     ORDER BY (code = st.code) DESC LIMIT 1;
    IF v_svc IS NOT NULL THEN
      UPDATE bookable_service SET code = st.code, name = st.name, description = st.descr, price = st.price,
             photo_url = coalesce(photo_url, st.photo), accent = coalesce(accent, st.accent),
             price_confirmed = true, online_bookable = true, sales_background = true, sort_order = st.n,
             min_slots = 1, max_slots = 11, duration_min = 60, buffer_min = 0, deposit_pct = 0
       WHERE id = v_svc;
      UPDATE bookable_resource SET name = st.resource_name
       WHERE id IN (SELECT resource_id FROM service_resource WHERE service_id = v_svc);
      CONTINUE;
    END IF;
    SELECT id INTO v_res FROM bookable_resource WHERE business_unit_id = bu.id AND name = st.resource_name;
    IF v_res IS NULL THEN
      INSERT INTO bookable_resource (tenant_id, business_unit_id, kind, name)
      VALUES (bu.tenant_id, bu.id, 'booth', st.resource_name) RETURNING id INTO v_res;
    END IF;
    INSERT INTO bookable_service (tenant_id, business_unit_id, code, name, description, mode, duration_min, buffer_min,
                                  min_slots, max_slots, price, deposit_pct, online_bookable, is_active,
                                  sales_background, price_confirmed, sort_order, photo_url, accent)
    VALUES (bu.tenant_id, bu.id, st.code, st.name, st.descr, 'slot', 60, 0, 1, 11, st.price, 0, true, true,
            true, true, st.n, st.photo, st.accent)
    RETURNING id INTO v_svc;
    INSERT INTO service_resource (tenant_id, service_id, resource_id, business_unit_id, role)
    VALUES (bu.tenant_id, v_svc, v_res, bu.id, 'background');
  END LOOP;

  -- Sessions run from 9am to 8pm every day.
  DELETE FROM resource_hours WHERE resource_id IN (
    SELECT sr.resource_id FROM service_resource sr JOIN bookable_service s ON s.id = sr.service_id
     WHERE s.business_unit_id = bu.id AND s.sales_background);
  INSERT INTO resource_hours (resource_id, business_unit_id, weekday, opens, closes)
  SELECT DISTINCT sr.resource_id, bu.id, d, time '09:00', time '20:00'
    FROM service_resource sr JOIN bookable_service s ON s.id = sr.service_id, generate_series(1, 7) d
   WHERE s.business_unit_id = bu.id AND s.sales_background;

  -- Extras, the multi-set package (5%) and the receipt footer, as before (never overwritten).
  INSERT INTO sales_extra (tenant_id, business_unit_id, code, name, description, per_hour, price, price_confirmed, is_test, sort_order)
  SELECT bu.tenant_id, bu.id, code, name, descr, per_hour, price, is_test, is_test, n FROM (VALUES
    (1, 'LIGHT',   'Lighting upgrade',            'Extra lights and modifiers on the set.',          true,  5000::numeric, false),
    (2, 'CAMOP',   'Camera + operator',           'Camera kit with an operator.',                    true,  15000, false),
    (3, 'ASSIST',  'Content assistant',           'An assistant on set (props, cues, phone).',       true,  5000,  false),
    (4, 'MAKEUP',  'Makeup artist',               'One look, one person.',                           false, 15000, false),
    (5, 'EDIT',    'Basic video edit',            'Per finished video, up to 60 seconds.',           false, 10000, false),
    (6, 'GUEST',   'Extra guest',                 'Each guest above four on set.',                   false, 2000,  false),
    (99, 'TEST200', 'TEST: Paystack ₦200 check',  'Test item for checking live Paystack payments. Switch it off after the test.', false, 200, true)
  ) AS t(n, code, name, descr, per_hour, price, is_test)
  ON CONFLICT (business_unit_id, code) DO NOTHING;

  INSERT INTO sales_package (tenant_id, business_unit_id, code, name, description, min_backgrounds, discount_pct, price_confirmed)
  VALUES (bu.tenant_id, bu.id, 'MULTI', 'Multi-set package',
          'Two or more sets held for the same hours; the customer moves between them. Each set is priced separately, then 5% off.',
          2, 5, true)
  ON CONFLICT (business_unit_id, code) DO NOTHING;

  INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
  VALUES (bu.tenant_id, bu.id, 'sales.receipt_footer',
          to_jsonb('Thank you for creating with ORÄ Content Haus. Bookings can be moved up to 24 hours before the start time.'::text))
  ON CONFLICT (business_unit_id, key) DO NOTHING;

  -- ORA is not VAT-registered: no VAT (and no service charge).
  INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
  SELECT bu.tenant_id, bu.id, k, '0'::jsonb FROM unnest(ARRAY['tax.vat_pct', 'charges.service_pct']) k
  ON CONFLICT (business_unit_id, key) DO UPDATE SET value = EXCLUDED.value;

  -- The public booking page: open, 75% deposit online, early-bird prices to 31 Dec 2026.
  INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
  VALUES (bu.tenant_id, bu.id, 'online.enabled', 'true'), (bu.tenant_id, bu.id, 'online.deposit_pct', '75')
  ON CONFLICT (business_unit_id, key) DO UPDATE SET value = EXCLUDED.value;
  INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
  VALUES (bu.tenant_id, bu.id, 'sales.promo_until', '"2026-12-31"'),
         (bu.tenant_id, bu.id, 'sales.promo_label', to_jsonb('Early-bird promo prices'::text)),
         (bu.tenant_id, bu.id, 'online.hold_minutes', '15')
  ON CONFLICT (business_unit_id, key) DO NOTHING;
  UPDATE sales_package SET name = 'Multi-set package',
         description = 'Two or more sets held for the same hours; the customer moves between them. Each set is priced separately, then 5% off.'
   WHERE business_unit_id = bu.id AND code = 'MULTI' AND name = 'Multi-background package';
END $$;

-- ---------------------------------------------------------------------
-- Booking online (run only by the tenant's "Online booking" system account)
-- ---------------------------------------------------------------------
-- p_items: [{"serviceId": uuid, "startsAt": timestamptz, "hours": n}], one per set and run of sessions.
-- The multi-set package applies by itself when two or more different sets are held for the same hours.
CREATE FUNCTION ch.create_online_sale(p_bu uuid, p_customer uuid, p_items jsonb, p_notes text, p_token_hash bytea,
                                      p_reference text, p_gateway text, p_return_url text, p_ip inet)
RETURNS TABLE (sale_id uuid, sale_number text, total numeric, deposit numeric, discount numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  i       jsonb;
  v_pkg   sales_package%ROWTYPE;
  v_use   uuid;
  v_sale  uuid;
  v_pct   numeric;
  v_hold  integer;
  v_dep   numeric;
  s       studio_sale%ROWTYPE;
BEGIN
  PERFORM web.require_agent();
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'choose a set and a time' USING ERRCODE = 'check_violation';
  END IF;
  IF jsonb_array_length(p_items) > 12 THEN
    RAISE EXCEPTION 'that is too many sets for one online booking; please call us' USING ERRCODE = 'check_violation';
  END IF;
  FOR i IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    IF NOT EXISTS (SELECT 1 FROM bookable_service WHERE id = (i ->> 'serviceId')::uuid AND business_unit_id = p_bu
                     AND sales_background AND online_bookable AND is_active) THEN
      RAISE EXCEPTION 'that set cannot be booked online' USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;

  SELECT * INTO v_pkg FROM sales_package WHERE business_unit_id = p_bu AND is_active ORDER BY discount_pct DESC, code LIMIT 1;
  IF FOUND
     AND (SELECT count(DISTINCT x ->> 'serviceId') FROM jsonb_array_elements(p_items) x) >= v_pkg.min_backgrounds
     AND (SELECT count(DISTINCT ((x ->> 'startsAt')::timestamptz, (x ->> 'hours')::integer)) FROM jsonb_array_elements(p_items) x) = 1 THEN
    v_use := v_pkg.id;
  END IF;

  v_sale := ch.create_sale(p_bu, p_customer, v_use, p_items, '[]', '[]', 'online', p_notes);
  v_pct := coalesce((SELECT (value #>> '{}')::numeric FROM business_unit_setting WHERE business_unit_id = p_bu AND key = 'online.deposit_pct'), 75);
  v_hold := coalesce((SELECT (value #>> '{}')::integer FROM business_unit_setting WHERE business_unit_id = p_bu AND key = 'online.hold_minutes'), 15);
  SELECT * INTO s FROM studio_sale WHERE id = v_sale;
  v_dep := least(s.total, ceil(s.total * greatest(least(v_pct, 100), 0) / 100));
  UPDATE studio_sale SET hold_expires_at = CASE WHEN v_dep > 0 THEN now() + make_interval(mins => v_hold) END,
         deposit_due = v_dep, manage_token_hash = p_token_hash, online_ip = p_ip
   WHERE id = v_sale;
  IF v_dep > 0 THEN
    PERFORM ch.start_request(v_sale, v_dep, p_reference, p_gateway, v_hold);
    UPDATE studio_payment_request SET gateway_data = gateway_data || jsonb_build_object('return_url', p_return_url)
     WHERE reference = p_reference;
  ELSE
    PERFORM sec.notify_unit(p_bu, 'OPS', 'online_booking', 'New online booking', s.sale_number || ': no deposit needed.',
      '/content-house/' || p_bu || '/sales/' || v_sale);
  END IF;
  RETURN QUERY SELECT v_sale, s.sale_number, s.total, v_dep, s.discount_amount;
END $$;

-- A fresh payment page for an online sale whose hold is still running (the first one was closed or failed).
CREATE FUNCTION ch.restart_online_payment(p_sale uuid, p_reference text, p_gateway text, p_return_url text) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s studio_sale%ROWTYPE; v_mins integer;
BEGIN
  PERFORM web.require_agent();
  SELECT * INTO s FROM studio_sale WHERE id = p_sale AND tenant_id = sec.current_tenant_id() FOR UPDATE;
  IF NOT FOUND OR s.status <> 'open' OR s.hold_expires_at IS NULL OR s.hold_expires_at <= now() OR ch.sum_of(s.id, 'payment') > 0 THEN
    RAISE EXCEPTION 'this booking has nothing to pay online' USING ERRCODE = 'check_violation';
  END IF;
  v_mins := greatest(1, ceil(extract(epoch FROM s.hold_expires_at - now()) / 60)::integer);
  PERFORM ch.start_request(s.id, s.deposit_due, p_reference, p_gateway, v_mins);
  UPDATE studio_payment_request SET gateway_data = gateway_data || jsonb_build_object('return_url', p_return_url)
   WHERE reference = p_reference;
  RETURN s.deposit_due;
END $$;

-- Releases online bookings whose deposit was not paid before the hold ran out.
CREATE FUNCTION ch.expire_online_sales() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s studio_sale%ROWTYPE; n integer := 0;
BEGIN
  PERFORM web.require_agent();
  FOR s IN SELECT * FROM studio_sale
            WHERE tenant_id = sec.current_tenant_id() AND status = 'open' AND source = 'online'
              AND hold_expires_at < now() AND ch.sum_of(id, 'payment') = 0
            FOR UPDATE SKIP LOCKED LOOP
    UPDATE studio_payment_request SET status = 'expired' WHERE sale_id = s.id AND status = 'pending';
    PERFORM ch.release(s, 'Online deposit not paid in time');
    UPDATE studio_sale SET hold_expires_at = NULL WHERE id = s.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Online sales about to be released that still have a payment page open (checked with the gateway first).
CREATE FUNCTION ch.expiring_online_payments()
RETURNS TABLE (reference text, amount numeric, currency char(3), gateway_data jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT q.reference, q.amount, q.currency, q.gateway_data
    FROM studio_sale s JOIN studio_payment_request q ON q.sale_id = s.id AND q.status = 'pending'
   WHERE s.tenant_id = sec.current_tenant_id() AND sec.current_user_id() = web.agent(s.tenant_id)
     AND s.status = 'open' AND s.source = 'online' AND s.hold_expires_at < now()
   LIMIT 10
$$;

-- Which tenant an online booking link belongs to.
CREATE FUNCTION ch.resolve_online(p_token_hash bytea, OUT tenant_id uuid, OUT agent_id uuid, OUT sale_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.tenant_id, web.agent(s.tenant_id), s.id FROM studio_sale s WHERE s.manage_token_hash = p_token_hash
$$;

-- What the customer's private link shows: their own booking only.
CREATE FUNCTION ch.online_summary(p_sale uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT jsonb_build_object(
    'saleNumber', s.sale_number, 'status', s.status, 'total', s.total, 'discount', s.discount_amount,
    'depositDue', s.deposit_due, 'paid', ch.sum_of(s.id, 'payment'), 'refunded', ch.sum_of(s.id, 'refund'),
    'balanceDue', greatest(ch.balance_due(s.id), 0), 'holdExpiresAt', s.hold_expires_at, 'createdAt', s.created_at,
    'unitName', bu.name, 'timeZone', bu.time_zone, 'guestName', c.full_name,
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('name', sv.name, 'startsAt', a.starts_at, 'endsAt', a.ends_at,
                        'hours', l.qty, 'amount', l.amount, 'status', a.status, 'photo', sv.photo_url, 'accent', sv.accent)
                        ORDER BY a.starts_at, sv.sort_order)
                        FROM studio_sale_line l JOIN appointment a ON a.id = l.appointment_id
                        JOIN bookable_service sv ON sv.id = l.service_id WHERE l.sale_id = s.id), '[]'),
    'payment', (SELECT jsonb_build_object('reference', q.reference, 'status', q.status, 'amount', q.amount,
                         'url', q.payment_url, 'gatewayData', q.gateway_data, 'currency', q.currency)
                  FROM studio_payment_request q WHERE q.sale_id = s.id ORDER BY q.created_at DESC LIMIT 1))
    FROM studio_sale s JOIN business_unit bu ON bu.id = s.business_unit_id JOIN customer c ON c.id = s.customer_id
   WHERE s.id = p_sale AND s.tenant_id = sec.current_tenant_id() AND sec.current_user_id() = web.agent(s.tenant_id)
$$;

-- A paid online deposit releases the hold and tells the studio's staff.
CREATE OR REPLACE FUNCTION ch.apply_gateway_result(p_reference text, p_status text, p_amount numeric, p_currency text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q studio_payment_request%ROWTYPE; s studio_sale%ROWTYPE; v_problem text;
BEGIN
  SELECT * INTO q FROM studio_payment_request WHERE reference = p_reference AND tenant_id = sec.current_tenant_id() FOR UPDATE;
  IF NOT FOUND OR NOT sec.has_scope(q.business_unit_id, 'FIN', true) THEN
    RAISE EXCEPTION 'payment not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF q.status = 'paid' THEN RETURN 'paid'; END IF;
  IF p_status <> 'success' THEN
    UPDATE studio_payment_request SET gateway_data = gateway_data || jsonb_build_object('last_status', p_status, 'checked_at', now()),
           status = CASE WHEN p_status IN ('failed', 'abandoned', 'reversed') THEN 'failed'::studio_request_status ELSE status END
     WHERE reference = q.reference;
    RETURN p_status;
  END IF;
  SELECT * INTO s FROM studio_sale WHERE id = q.sale_id FOR UPDATE;
  IF round(p_amount * 100) <> round(q.amount * 100) OR coalesce(p_currency, q.currency) <> q.currency THEN
    v_problem := 'the amount paid does not match the payment asked for';
  ELSIF s.status = 'cancelled' THEN
    v_problem := 'the sale was cancelled before the payment arrived';
  ELSIF q.amount > ch.balance_due(s.id) THEN
    v_problem := 'the sale was already paid another way';
  END IF;
  UPDATE studio_payment_request SET status = 'paid', paid_at = now(),
         gateway_data = gateway_data || jsonb_build_object('paid_amount', p_amount) || CASE WHEN v_problem IS NOT NULL
           THEN jsonb_build_object('problem', v_problem) ELSE '{}' END
   WHERE reference = q.reference;
  IF v_problem IS NOT NULL THEN
    PERFORM sec.notify_unit(s.business_unit_id, 'FIN', 'refund', 'Paystack payment needs a refund',
      s.sale_number || ' · ' || q.reference || ': ' || v_problem || '. Refund it from the Paystack dashboard.',
      '/content-house/' || s.business_unit_id || '/sales/' || s.id);
    RETURN 'problem';
  END IF;
  PERFORM ch.add_payment(s.id, 'card', q.amount, q.reference, 'paystack');
  IF s.source = 'online' AND s.hold_expires_at IS NOT NULL THEN
    UPDATE studio_sale SET hold_expires_at = NULL WHERE id = s.id;
    PERFORM sec.notify_unit(s.business_unit_id, 'OPS', 'online_booking', 'New online booking',
      s.sale_number || ': deposit of ₦' || to_char(q.amount, 'FM999,999,999,990') || ' paid online. Balance at the studio: ₦'
        || to_char(greatest(ch.balance_due(s.id), 0), 'FM999,999,999,990') || '.',
      '/content-house/' || s.business_unit_id || '/sales/' || s.id);
  END IF;
  RETURN 'paid';
END $$;

-- Bring the existing Content Haus units onto the real sets.
SELECT ch.seed_pricelist(id) FROM business_unit WHERE unit_type = 'content_studio';

REVOKE ALL ON FUNCTION ch.create_online_sale(uuid, uuid, jsonb, text, bytea, text, text, text, inet),
  ch.restart_online_payment(uuid, text, text, text), ch.expire_online_sales(), ch.expiring_online_payments(),
  ch.resolve_online(bytea), ch.online_summary(uuid), ch.seed_pricelist(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ch.create_online_sale(uuid, uuid, jsonb, text, bytea, text, text, text, inet),
  ch.restart_online_payment(uuid, text, text, text), ch.expire_online_sales(), ch.expiring_online_payments(),
  ch.resolve_online(bytea), ch.online_summary(uuid) TO giddy_app;

-- The tenant's public address when the platform has just one (for the short link /studio).
CREATE FUNCTION web.default_slug() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN count(*) = 1 THEN min(public_slug) END FROM tenant WHERE status = 'active' AND public_slug IS NOT NULL
$$;
REVOKE ALL ON FUNCTION web.default_slug() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION web.default_slug() TO giddy_app;
