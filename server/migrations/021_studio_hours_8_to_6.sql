-- 021 ORÄ Content Haus opens 8am to 6pm every day (decided by Johnson, 19 Dec 2026; was 9am to 8pm).
-- Sessions are 60 minutes, so the last one starts at 5pm and a run is at most 10 sessions.
-- Applies to every set (sales background) of every Content Haus unit. Bookings already made keep
-- their times; staff can see any that now fall outside the hours on the Sales point board.
DELETE FROM resource_hours WHERE resource_id IN (
  SELECT sr.resource_id
    FROM service_resource sr
    JOIN bookable_service s ON s.id = sr.service_id
    JOIN business_unit bu ON bu.id = s.business_unit_id
   WHERE s.sales_background AND bu.unit_type = 'content_studio');

INSERT INTO resource_hours (resource_id, business_unit_id, weekday, opens, closes)
SELECT DISTINCT sr.resource_id, s.business_unit_id, d, time '08:00', time '18:00'
  FROM service_resource sr
  JOIN bookable_service s ON s.id = sr.service_id
  JOIN business_unit bu ON bu.id = s.business_unit_id,
       generate_series(1, 7) d
 WHERE s.sales_background AND bu.unit_type = 'content_studio';

UPDATE bookable_service s SET max_slots = 10
  FROM business_unit bu
 WHERE bu.id = s.business_unit_id AND bu.unit_type = 'content_studio'
   AND s.sales_background AND s.max_slots > 10;

-- The pricelist seed (used for new Content Haus units) gives sets the same hours from now on.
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
             min_slots = 1, max_slots = 10, duration_min = 60, buffer_min = 0, deposit_pct = 0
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
    VALUES (bu.tenant_id, bu.id, st.code, st.name, st.descr, 'slot', 60, 0, 1, 10, st.price, 0, true, true,
            true, true, st.n, st.photo, st.accent)
    RETURNING id INTO v_svc;
    INSERT INTO service_resource (tenant_id, service_id, resource_id, business_unit_id, role)
    VALUES (bu.tenant_id, v_svc, v_res, bu.id, 'background');
  END LOOP;

  -- Sessions run from 8am to 6pm every day (the last one starts at 5pm).
  DELETE FROM resource_hours WHERE resource_id IN (
    SELECT sr.resource_id FROM service_resource sr JOIN bookable_service s ON s.id = sr.service_id
     WHERE s.business_unit_id = bu.id AND s.sales_background);
  INSERT INTO resource_hours (resource_id, business_unit_id, weekday, opens, closes)
  SELECT DISTINCT sr.resource_id, bu.id, d, time '08:00', time '18:00'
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
