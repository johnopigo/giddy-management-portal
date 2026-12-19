-- 022 Content Haus set changes (Johnson, 19 Dec 2026):
--   * Halo is ₦20,000 a session (was ₦25,000).
--   * The Duo is renamed. Its two sides are Flip (Set No. 07, the sandstone wall with lit cut-outs)
--     and Flip II (Set No. 08, the black panelled wall). Each side is ₦15,000, both are ₦25,000, and
--     all three stay on ONE bookable space, so two different customers can never hold the two sides
--     in the same hour. The public page shows each side as its own set; "Flip & Flip II" (both
--     sides) is offered on both. Receipts already issued keep the name they were issued with.
--   * The Backdrop photo has no stool now and its paper colour (pink, red, white, nude) changes on
--     the public page; the description says so.
-- whole_set marks a way of selling that takes every side of a shared set (Flip & Flip II).

ALTER TABLE bookable_service ADD COLUMN IF NOT EXISTS whole_set boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN bookable_service.whole_set IS
  'Sells every side of a set that has several sides on one bookable space (for example Flip & Flip II).';

-- Halo
UPDATE bookable_service s SET price = 20000, price_confirmed = true
  FROM business_unit bu
 WHERE bu.id = s.business_unit_id AND bu.unit_type = 'content_studio' AND s.code = 'HALO';

-- Duo one side -> Flip
UPDATE bookable_service s SET code = 'FLIP', name = 'Flip', sort_order = 7,
       description = 'A sculpted, warm sandstone wall with glowing organic cut-outs and a cognac velvet armchair: artistic, textured and cinematic, for experimental portraits, luxury fashion and editorial stories.',
       photo_url = CASE WHEN s.photo_url IS NULL OR s.photo_url = '/content-haus/sets/duo.jpg' THEN '/content-haus/sets/flip.jpg' ELSE s.photo_url END,
       accent = CASE WHEN s.accent IS NULL OR s.accent = '#7d7a5f' THEN '#a0582f' ELSE s.accent END
  FROM business_unit bu
 WHERE bu.id = s.business_unit_id AND bu.unit_type = 'content_studio' AND s.code = 'DUO1';

-- Duo both sides -> Flip & Flip II
UPDATE bookable_service s SET code = 'FLIPBOTH', name = 'Flip & Flip II', sort_order = 9, whole_set = true,
       description = 'Flip and Flip II are the two sides of one set. Book one side, or both and move between them. Only one customer uses the set each session.',
       photo_url = CASE WHEN s.photo_url IS NULL OR s.photo_url = '/content-haus/sets/duo.jpg' THEN '/content-haus/sets/flip.jpg' ELSE s.photo_url END,
       accent = CASE WHEN s.accent IS NULL OR s.accent = '#7d7a5f' THEN '#a0582f' ELSE s.accent END
  FROM business_unit bu
 WHERE bu.id = s.business_unit_id AND bu.unit_type = 'content_studio' AND s.code = 'DUO2';

UPDATE bookable_resource r SET name = 'Flip & Flip II'
 WHERE r.id IN (SELECT sr.resource_id FROM service_resource sr JOIN bookable_service s ON s.id = sr.service_id
                 WHERE s.code IN ('FLIP', 'FLIPBOTH') AND s.sales_background)
   AND r.name = 'Duo';

-- Flip II: a new way of selling on the same space as Flip.
WITH f AS (
  SELECT s.tenant_id, s.business_unit_id, s.price, s.is_active, s.online_bookable, sr.resource_id
    FROM bookable_service s
    JOIN business_unit bu ON bu.id = s.business_unit_id AND bu.unit_type = 'content_studio'
    JOIN LATERAL (SELECT resource_id FROM service_resource WHERE service_id = s.id ORDER BY role LIMIT 1) sr ON true
   WHERE s.code = 'FLIP'
     AND NOT EXISTS (SELECT 1 FROM bookable_service o WHERE o.business_unit_id = s.business_unit_id AND o.code = 'FLIP2')
), ins AS (
  INSERT INTO bookable_service (tenant_id, business_unit_id, code, name, description, mode, duration_min, buffer_min,
                                min_slots, max_slots, price, deposit_pct, online_bookable, is_active,
                                sales_background, price_confirmed, sort_order, photo_url, accent)
  SELECT f.tenant_id, f.business_unit_id, 'FLIP2', 'Flip II',
         'Deep matte charcoal-black panelling, a plush cream bouclé lounge chair and a tall white urn of pampas: moody, sculptural and bold, for high-contrast portraits, luxury fashion and intimate campaigns.',
         'slot', 60, 0, 1, 10, f.price, 0, f.online_bookable, f.is_active, true, true, 8,
         '/content-haus/sets/flip-ii.jpg', '#4a443d'
    FROM f
  RETURNING id, tenant_id, business_unit_id
)
INSERT INTO service_resource (tenant_id, service_id, resource_id, business_unit_id, role)
SELECT ins.tenant_id, ins.id, f.resource_id, ins.business_unit_id, 'background'
  FROM ins JOIN f ON f.business_unit_id = ins.business_unit_id;

-- Backdrop: after the Flip sets; new description and a rose accent to go with the colours.
UPDATE bookable_service s SET sort_order = 10,
       description = CASE WHEN s.description = 'A seamless colour backdrop for clean portraits, products and full-length looks.'
                          THEN 'A seamless paper backdrop in pink, red, white or nude: clean portraits, products and full-length looks.'
                          ELSE s.description END,
       accent = CASE WHEN s.accent IS NULL OR s.accent = '#a0703d' THEN '#b0546a' ELSE s.accent END
  FROM business_unit bu
 WHERE bu.id = s.business_unit_id AND bu.unit_type = 'content_studio' AND s.code = 'BACKDROP1' AND s.sort_order = 9;

-- New Content Haus units get the same sets.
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
       '/content-haus/sets/backdrop.jpg', '#b0546a', false)
    ) AS t(n, code, legacy, resource_name, name, price, descr, photo, accent, whole) LOOP
    SELECT id INTO v_svc FROM bookable_service
     WHERE business_unit_id = bu.id AND (code = st.code OR (st.legacy IS NOT NULL AND code = st.legacy))
     ORDER BY (code = st.code) DESC LIMIT 1;
    IF v_svc IS NOT NULL THEN
      UPDATE bookable_service SET code = st.code, name = st.name, description = st.descr, price = st.price,
             photo_url = coalesce(photo_url, st.photo), accent = coalesce(accent, st.accent),
             price_confirmed = true, online_bookable = true, sales_background = true, sort_order = st.n,
             min_slots = 1, max_slots = 10, duration_min = 60, buffer_min = 0, deposit_pct = 0, whole_set = st.whole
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
    VALUES (bu.tenant_id, bu.id, st.code, st.name, st.descr, 'slot', 60, 0, 1, 10, st.price, 0, true, true,
            true, true, st.n, st.photo, st.accent, st.whole)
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
