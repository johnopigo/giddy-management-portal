-- Full House is a single sale option, reserving each current studio booth simultaneously.
-- Each distinct role in the booking engine is mandatory, rather than an alternative resource.
CREATE FUNCTION ch.ensure_full_house(p_bu uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE bu business_unit%ROWTYPE; v_service uuid;
BEGIN
  SELECT * INTO bu FROM business_unit WHERE id=p_bu AND unit_type='content_studio';
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM bookable_service WHERE business_unit_id=p_bu AND sales_background AND code<>'FULLHOUSE') THEN RETURN; END IF;
  INSERT INTO bookable_service (tenant_id,business_unit_id,code,name,description,mode,duration_min,buffer_min,
     min_slots,max_slots,price,deposit_pct,online_bookable,is_active,sales_background,price_confirmed,sort_order,photo_url,accent,whole_set)
  VALUES (bu.tenant_id,p_bu,'FULLHOUSE','Full House','Enjoy exclusive access to all current studio sets in one session. Move between backgrounds at your own pace. Illustrative studio image.',
     'slot',60,0,1,9,135000,0,true,true,true,true,99,'/content-haus/sets/full-house.jpg','#8a6a3a',false)
  ON CONFLICT (business_unit_id,code) DO NOTHING;
  SELECT id INTO v_service FROM bookable_service WHERE business_unit_id=p_bu AND code='FULLHOUSE';
  INSERT INTO service_resource (tenant_id,service_id,resource_id,business_unit_id,role)
  SELECT bu.tenant_id,v_service,r.id,p_bu,'set '||translate(substr(replace(r.id::text,'-',''),1,25),'0123456789','ghijklmnop')
  FROM bookable_resource r WHERE r.business_unit_id=p_bu AND r.kind='booth' AND r.is_active
    AND EXISTS (SELECT 1 FROM service_resource sr JOIN bookable_service s ON s.id=sr.service_id
      WHERE sr.resource_id=r.id AND s.sales_background AND s.is_active AND s.code<>'FULLHOUSE')
  ON CONFLICT (service_id,resource_id) DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION ch.ensure_full_house(uuid) FROM PUBLIC;
SELECT ch.ensure_full_house(id) FROM business_unit WHERE unit_type='content_studio';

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
       '/content-haus/sets/russet.jpg', '#9a3f2f', false),
      (2, 'MOSS', 'BG2', 'The Moss', 'The Moss', 20000,
       'Moss-green velvet curves against textured cream plaster: organic, playful and made for fashion, campaigns and relaxed luxury.',
       '/content-haus/sets/moss.jpg', '#56632f', false),
      (3, 'DUSK', 'BG3', 'Dusk', 'Dusk', 25000,
       'Cocoa-taupe panelling, soft twilight sconces and golden pampas: quiet luxury for refined portraits and slow storytelling.',
       '/content-haus/sets/dusk.jpg', '#6a4f4c', false),
      (4, 'HALO', 'BG4', 'Halo', 'Halo', 20000,
       'A backlit golden ring on warm limestone plaster: dreamy and glowing, made for beauty, luxury fashion and intimate portraits.',
       '/content-haus/sets/halo.jpg', '#a57a35', false),
      (5, 'IVORY', 'BG5', 'The Ivory', 'The Ivory', 20000,
       'Three sculpted ivory arches in calm symmetry: bright, clean and ideal for bridal, fashion, lifestyle and product shots.',
       '/content-haus/sets/ivory.jpg', '#8a7653', false),
      (6, 'NOOK', 'BG6', 'The Nook', 'The Nook', 20000,
       'An organic ivory alcove with glowing niches and curated ceramics: whimsical, tactile and made for lifestyle storytelling.',
       '/content-haus/sets/nook.jpg', '#9a7448', false),
      (7, 'FLIP', 'DUO1', 'Flip & Flip II', 'Flip', 15000,
       'A sculpted, warm sandstone wall with glowing organic cut-outs and a cognac velvet armchair: artistic, textured and cinematic, for experimental portraits, luxury fashion and editorial stories.',
       '/content-haus/sets/flip.jpg', '#a0582f', false),
      (8, 'FLIP2', NULL, 'Flip & Flip II', 'Flip II', 15000,
       'Deep matte charcoal-black panelling, a plush cream bouclé lounge chair and a tall white urn of pampas: moody, sculptural and bold, for high-contrast portraits, luxury fashion and intimate campaigns.',
       '/content-haus/sets/flip-ii.jpg', '#4a443d', false),
      (9, 'FLIPBOTH', 'DUO2', 'Flip & Flip II', 'Flip & Flip II', 25000,
       'Flip and Flip II are the two sides of one set. Book one side, or both and move between them. Only one customer uses the set each session.',
       '/content-haus/sets/flip.jpg', '#a0582f', true),
      (10, 'BACKDROP1', NULL, 'Backdrop', 'Backdrop', 20000,
       'A seamless paper backdrop in pink, red, white or nude: clean portraits, products and full-length looks.',
       '/content-haus/sets/backdrop.jpg', '#b0546a', false),
      (11, 'XMAS_IND', NULL, 'Christmas Shoot', 'Christmas Shoot · Individual', 30000,
       'Flowing white drapes, moss-green velvet seating, a festive tree with crimson ornaments and warm glowing candles: cosy holiday magic for solo portraits and group shoots up to five.',
       '/content-haus/sets/christmas-shoot.jpg', '#8c2329', false),
      (12, 'XMAS_GRP', NULL, 'Christmas Shoot', 'Christmas Shoot · Group (up to 5)', 40000,
       'Flowing white drapes, moss-green velvet seating, a festive tree with crimson ornaments and warm glowing candles: cosy holiday magic for solo portraits and group shoots up to five.',
       '/content-haus/sets/christmas-shoot.jpg', '#8c2329', false)
    ) AS t(n, code, legacy, resource_name, name, price, descr, photo, accent, whole) LOOP
    SELECT id INTO v_svc FROM bookable_service
     WHERE business_unit_id = bu.id AND (code = st.code OR (st.legacy IS NOT NULL AND code = st.legacy))
     ORDER BY (code = st.code) DESC LIMIT 1;
    IF v_svc IS NOT NULL THEN
      UPDATE bookable_service SET code = st.code, name = st.name, description = st.descr, price = st.price,
             photo_url = coalesce(photo_url, st.photo), accent = coalesce(accent, st.accent),
             price_confirmed = true, online_bookable = true, sales_background = true, sort_order = st.n,
             min_slots = 1, max_slots = 9, duration_min = 60, buffer_min = 0, deposit_pct = 0, whole_set = st.whole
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
                                  sales_background, price_confirmed, sort_order, photo_url, accent, whole_set)
    VALUES (bu.tenant_id, bu.id, st.code, st.name, st.descr, 'slot', 60, 0, 1, 9, st.price, 0, true, true,
            true, true, st.n, st.photo, st.accent, st.whole)
    RETURNING id INTO v_svc;
    INSERT INTO service_resource (tenant_id, service_id, resource_id, business_unit_id, role)
    VALUES (bu.tenant_id, v_svc, v_res, bu.id, 'background');
  END LOOP;

  -- Sessions run from 9am to 6pm every day (the last one starts at 5pm).
  DELETE FROM resource_hours WHERE resource_id IN (
    SELECT sr.resource_id FROM service_resource sr JOIN bookable_service s ON s.id = sr.service_id
     WHERE s.business_unit_id = bu.id AND s.sales_background);
  INSERT INTO resource_hours (resource_id, business_unit_id, weekday, opens, closes)
  SELECT DISTINCT sr.resource_id, bu.id, d, time '09:00', time '18:00'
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
  PERFORM ch.ensure_full_house(p_bu);
END $$;


CREATE OR REPLACE FUNCTION ch.create_sale(p_bu uuid, p_customer uuid, p_package uuid, p_backgrounds jsonb, p_extras jsonb,
                               p_payments jsonb, p_source booking_source, p_notes text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  bu        business_unit%ROWTYPE;
  pk        sales_package%ROWTYPE;
  v_sale    uuid;
  v_number  text;
  v_bg      jsonb;
  v_x       jsonb;
  v_p       jsonb;
  v_svc     bookable_service%ROWTYPE;
  v_extra   sales_extra%ROWTYPE;
  v_appt    uuid;
  v_hours   integer;
  v_qty     numeric;
  v_bg_sum  numeric := 0;
  v_ex_sum  numeric := 0;
  v_disc    numeric := 0;
  v_vatpct  numeric;
  v_vat     numeric;
  v_total   numeric;
  v_je      bigint;
  v_lines   jsonb := '[]';
  v_starts  timestamptz;
  v_full boolean;
BEGIN
  SELECT * INTO bu FROM business_unit WHERE id = p_bu AND tenant_id = sec.current_tenant_id();
  IF NOT FOUND OR NOT sec.has_scope(p_bu, 'FIN') THEN RAISE EXCEPTION 'business unit not found' USING ERRCODE = 'no_data_found'; END IF;
  IF bu.unit_type <> 'content_studio' THEN
    RAISE EXCEPTION 'Content Haus sales are for the content studio' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT sec.has_scope(p_bu, 'FIN', true) OR NOT sec.has_scope(p_bu, 'OPS', true) THEN
    RAISE EXCEPTION 'you cannot sell in this unit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM customer WHERE id = p_customer AND tenant_id = bu.tenant_id) THEN
    RAISE EXCEPTION 'choose the customer' USING ERRCODE = 'check_violation';
  END IF;
  p_backgrounds := coalesce(p_backgrounds, '[]');
  p_extras := coalesce(p_extras, '[]');
  IF jsonb_array_length(p_backgrounds) + jsonb_array_length(p_extras) = 0 THEN
    RAISE EXCEPTION 'add a background or an extra to the sale' USING ERRCODE = 'check_violation';
  END IF;

  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(p_backgrounds) b
    JOIN bookable_service s ON s.id = (b->>'serviceId')::uuid WHERE s.business_unit_id=p_bu AND s.code='FULLHOUSE') INTO v_full;
  IF v_full AND (jsonb_array_length(p_backgrounds) <> 1 OR p_package IS NOT NULL) THEN
    RAISE EXCEPTION 'Full House must be booked on its own; other set discounts do not apply' USING ERRCODE='check_violation';
  END IF;

  IF p_package IS NOT NULL THEN
    SELECT * INTO pk FROM sales_package WHERE id = p_package AND business_unit_id = p_bu;
    IF NOT FOUND OR NOT pk.is_active THEN RAISE EXCEPTION 'that package is not offered' USING ERRCODE = 'check_violation'; END IF;
    IF (SELECT count(DISTINCT b ->> 'serviceId') FROM jsonb_array_elements(p_backgrounds) b) < pk.min_backgrounds THEN
      RAISE EXCEPTION '% needs at least % different backgrounds', pk.name, pk.min_backgrounds USING ERRCODE = 'check_violation';
    END IF;
    IF (SELECT count(DISTINCT ((b ->> 'startsAt')::timestamptz, (b ->> 'hours')::integer)) FROM jsonb_array_elements(p_backgrounds) b) > 1 THEN
      RAISE EXCEPTION 'a package holds all its backgrounds for the same hours, so the customer can move between them'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  v_number := inv.next_doc_number(p_bu, 'SAL');
  INSERT INTO studio_sale (tenant_id, business_unit_id, sale_number, customer_id, package_id, source, background_total, extras_total,
                           total, notes, created_by)
  VALUES (bu.tenant_id, p_bu, v_number, p_customer, p_package, coalesce(p_source, 'walk_in'), 0, 0, 0,
          coalesce(trim(p_notes), ''), sec.current_user_id())
  RETURNING id INTO v_sale;

  FOR v_bg IN SELECT * FROM jsonb_array_elements(p_backgrounds) LOOP
    SELECT * INTO v_svc FROM bookable_service WHERE id = (v_bg ->> 'serviceId')::uuid AND business_unit_id = p_bu;
    IF NOT FOUND OR NOT v_svc.sales_background THEN RAISE EXCEPTION 'that background is not on the pricelist' USING ERRCODE = 'check_violation'; END IF;
    v_hours := (v_bg ->> 'hours')::integer;
    v_starts := (v_bg ->> 'startsAt')::timestamptz;
    v_appt := bk.book(v_svc.id, p_customer, v_starts, v_hours, coalesce(p_source, 'walk_in'),
                      'Sale ' || v_number, '{}');
    UPDATE appointment SET sale_id = v_sale, deposit_due = 0 WHERE id = v_appt;
    INSERT INTO studio_sale_line (tenant_id, business_unit_id, sale_id, line_type, description, service_id, appointment_id, qty, unit_price, amount)
    VALUES (bu.tenant_id, p_bu, v_sale, 'background',
            v_svc.name || ' · ' || bk.local_label(p_bu, v_starts) || ' · ' || v_hours || CASE WHEN v_hours = 1 THEN ' hour' ELSE ' hours' END,
            v_svc.id, v_appt, v_hours, v_svc.price, v_svc.price * v_hours);
    v_bg_sum := v_bg_sum + v_svc.price * v_hours;
  END LOOP;

  FOR v_x IN SELECT * FROM jsonb_array_elements(p_extras) LOOP
    SELECT * INTO v_extra FROM sales_extra WHERE id = (v_x ->> 'extraId')::uuid AND business_unit_id = p_bu;
    IF NOT FOUND OR NOT v_extra.is_active THEN RAISE EXCEPTION 'that extra is not offered' USING ERRCODE = 'check_violation'; END IF;
    v_qty := round(coalesce((v_x ->> 'qty')::numeric, 1), 2);
    IF v_qty <= 0 OR v_qty > 1000 THEN RAISE EXCEPTION 'quantity must be above zero' USING ERRCODE = 'check_violation'; END IF;
    INSERT INTO studio_sale_line (tenant_id, business_unit_id, sale_id, line_type, description, extra_id, qty, unit_price, amount)
    VALUES (bu.tenant_id, p_bu, v_sale, 'extra', v_extra.name, v_extra.id, v_qty, v_extra.price, round(v_qty * v_extra.price, 2));
    v_ex_sum := v_ex_sum + round(v_qty * v_extra.price, 2);
  END LOOP;

  IF v_full THEN v_disc := round(v_bg_sum * 10 / 100, 2);
  ELSIF p_package IS NOT NULL THEN v_disc := round(v_bg_sum * pk.discount_pct / 100, 2); END IF;
  v_vatpct := pos.setting_pct(p_bu, 'tax.vat_pct', 0);
  v_vat := round((v_bg_sum - v_disc + v_ex_sum) * v_vatpct / 100, 2);
  v_total := v_bg_sum - v_disc + v_ex_sum + v_vat;

  IF v_total > 0 THEN
    v_je := fin.post_entry(p_bu, current_date, 'studio_sale', v_sale::text, 'Sale · ' || v_number, jsonb_build_array(
      jsonb_build_object('code', '1100', 'debit', v_total),
      jsonb_build_object('code', '4300', 'credit', v_bg_sum - v_disc + v_ex_sum),
      jsonb_build_object('code', '2100', 'credit', v_vat)));
  END IF;
  UPDATE studio_sale SET background_total = v_bg_sum, extras_total = v_ex_sum,
         discount_pct = CASE WHEN v_full THEN 10 WHEN p_package IS NOT NULL THEN pk.discount_pct ELSE 0 END, discount_amount = v_disc,
         vat_pct = v_vatpct, vat_amount = v_vat, total = v_total, journal_entry_id = v_je
   WHERE id = v_sale;

  FOR v_p IN SELECT * FROM jsonb_array_elements(coalesce(p_payments, '[]')) LOOP
    PERFORM ch.add_payment(v_sale, (v_p ->> 'method')::payment_method, (v_p ->> 'amount')::numeric, v_p ->> 'reference',
                           coalesce(v_p ->> 'channel', CASE WHEN v_p ->> 'method' = 'card' THEN 'bank_pos' ELSE 'desk' END));
  END LOOP;
  PERFORM ch.refresh_status(v_sale);
  RETURN v_sale;
END $$;


