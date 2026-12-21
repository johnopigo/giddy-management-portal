-- 019 ORA is not VAT-registered and charges no service charge (decided by Johnson, 19 Dec 2026).
-- Sets VAT and the service charge to 0 on every business unit (Spa, Apartments, Food & Beverage,
-- Content Haus). Both stay unit settings (Organisation → unit settings) for when that changes.
-- Bills, folios and tickets already posted keep the amounts they were posted with.
INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
SELECT bu.tenant_id, bu.id, k, '0'::jsonb
  FROM business_unit bu, unnest(ARRAY['tax.vat_pct', 'charges.service_pct']) k
ON CONFLICT (business_unit_id, key) DO UPDATE SET value = EXCLUDED.value;
