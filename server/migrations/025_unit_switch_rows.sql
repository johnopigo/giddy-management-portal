-- 025 Every business unit has a row in portal_unit_visibility, so the System Owner's on/off switch
-- (Organisation page) works for all of them. A unit without a row (made after go-live, or copied over
-- from Floot without one) showed as "Hidden until launch" and could not be switched on: the switch only
-- updated an existing row. New rows keep what the portal already showed (Content Haus on, others off),
-- so nothing changes for anyone until the Owner flips a switch. The API may now insert a row too.

INSERT INTO portal_unit_visibility (business_unit_id, tenant_id, visible)
SELECT bu.id, bu.tenant_id, bu.unit_type = 'content_studio'
  FROM business_unit bu
 WHERE NOT EXISTS (SELECT 1 FROM portal_unit_visibility pv WHERE pv.business_unit_id = bu.id);

GRANT INSERT ON portal_unit_visibility TO giddy_app;
