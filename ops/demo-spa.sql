-- Demo Spa price list, for trying online booking and Paystack test payments.
-- Safe to run again: it only adds what is missing and updates the demo services' prices.
--   docker compose --env-file .env.production exec -T db psql -U postgres -d giddy -v ON_ERROR_STOP=1 < ops/demo-spa.sql
-- To remove later: untick "Bookable online" on the DEMO-* services, or set online.enabled to false for the Spa.
BEGIN;
SET LOCAL ROLE giddy_owner;

CREATE TEMP TABLE demo_unit ON COMMIT DROP AS
  SELECT id, tenant_id FROM business_unit WHERE unit_type = 'spa' AND is_active ORDER BY created_at LIMIT 1;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM demo_unit) THEN RAISE EXCEPTION 'No active Spa unit found'; END IF; END $$;

-- The Spa is switched on in the portal (Organisation > Business unit visibility) and takes online bookings.
UPDATE portal_unit_visibility SET visible = true WHERE business_unit_id = (SELECT id FROM demo_unit) AND NOT visible;
INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
SELECT tenant_id, id, 'online.enabled', 'true'::jsonb FROM demo_unit
ON CONFLICT (business_unit_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

-- Two therapists and one treatment room, open 09:00-19:00 Monday to Saturday.
INSERT INTO bookable_resource (tenant_id, business_unit_id, kind, name)
SELECT u.tenant_id, u.id, r.kind::resource_kind, r.name
  FROM demo_unit u, (VALUES ('staff', 'Therapist Ada (demo)'), ('staff', 'Therapist Bisi (demo)'), ('room', 'Treatment Room 1 (demo)')) r(kind, name)
ON CONFLICT (business_unit_id, name) DO NOTHING;

INSERT INTO resource_hours (resource_id, business_unit_id, weekday, opens, closes)
SELECT r.id, r.business_unit_id, d, '09:00', '19:00'
  FROM bookable_resource r JOIN demo_unit u ON u.id = r.business_unit_id, generate_series(1, 6) d
 WHERE r.name LIKE '% (demo)'
ON CONFLICT DO NOTHING;

-- Demo price list (naira), 50% deposit paid online.
INSERT INTO bookable_service (tenant_id, business_unit_id, code, name, description, mode, duration_min, price, deposit_pct, online_bookable)
SELECT u.tenant_id, u.id, s.code, s.name, s.descr, 'service', s.mins, s.price, 50, true
  FROM demo_unit u, (VALUES
    ('DEMO-SWEDISH', 'Swedish Massage (60 min)', 'Relaxing full-body massage. Demo price.', 60, 25000),
    ('DEMO-DEEP',    'Deep Tissue Massage (90 min)', 'Firm pressure for tired muscles. Demo price.', 90, 35000),
    ('DEMO-FACIAL',  'Signature Facial (60 min)', 'Cleanse, exfoliate and hydrate. Demo price.', 60, 20000),
    ('DEMO-MANIPEDI','Manicure & Pedicure (75 min)', 'Hands and feet treatment. Demo price.', 75, 15000),
    ('DEMO-COUPLES', 'Couples Massage (60 min)', 'Side-by-side massage for two. Demo price.', 60, 45000)
  ) s(code, name, descr, mins, price)
ON CONFLICT (business_unit_id, code) DO UPDATE
  SET name = EXCLUDED.name, description = EXCLUDED.description, duration_min = EXCLUDED.duration_min,
      price = EXCLUDED.price, deposit_pct = EXCLUDED.deposit_pct, online_bookable = true, is_active = true;

-- Each service needs one therapist and the treatment room.
INSERT INTO service_resource (tenant_id, service_id, resource_id, business_unit_id, role)
SELECT s.tenant_id, s.id, r.id, s.business_unit_id, CASE r.kind WHEN 'room' THEN 'room' ELSE 'therapist' END
  FROM bookable_service s JOIN demo_unit u ON u.id = s.business_unit_id
  JOIN bookable_resource r ON r.business_unit_id = s.business_unit_id AND r.name LIKE '% (demo)'
 WHERE s.code LIKE 'DEMO-%'
ON CONFLICT DO NOTHING;

SELECT name, price, deposit_pct || '%' AS deposit FROM bookable_service s JOIN demo_unit u ON u.id = s.business_unit_id
 WHERE s.code LIKE 'DEMO-%' ORDER BY price;
COMMIT;
