-- 023 The apartments are "ORA Luxury Apartments" (Johnson, 20 Dec 2026), no longer Giddy.
-- The stored unit name shows to guests on the booking, manage-booking and payment pages, so the
-- default names are changed. A name someone already changed by hand is left alone. Also renames
-- the owner's legal entity and the tenant if they still carry the old Giddy name, since the legal
-- entity's name is printed on receipts.

UPDATE business_unit SET name = 'ORA Luxury Apartments'
 WHERE unit_type = 'apartments' AND name IN ('Luxury Apartments', 'Giddy Luxury Apartments');

UPDATE legal_entity SET name = 'ORA Lifestyle and Hospitality Ltd.'
 WHERE name = 'Giddy Luxury Apartments';

UPDATE tenant SET name = 'ORA Lifestyle and Hospitality Ltd.'
 WHERE name = 'Giddy Luxury Apartments';
