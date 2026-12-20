-- 024 The apartments are spelled "ORÄ Luxury Apartments", with the umlaut, to match ORÄ Spa and
-- ORÄ Content Haus (Johnson, 20 Dec 2026). Migration 023 stored "ORA Luxury Apartments"; this fixes
-- that name and the older defaults. A name someone changed by hand is left alone. The company's
-- legal name (ORA Lifestyle and Hospitality Ltd.) is not a brand name and stays as it is.

UPDATE business_unit SET name = 'ORÄ Luxury Apartments'
 WHERE unit_type = 'apartments'
   AND name IN ('ORA Luxury Apartments', 'Luxury Apartments', 'Giddy Luxury Apartments');
