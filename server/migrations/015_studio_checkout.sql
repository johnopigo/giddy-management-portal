-- One studio checkout pays for several separate booth appointments. Existing single
-- appointments/stays retain their original online_booking representation.
ALTER TABLE online_booking ADD CONSTRAINT online_booking_unit_uq UNIQUE (id, business_unit_id);

CREATE TABLE online_booking_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  business_unit_id uuid NOT NULL,
  online_booking_id uuid NOT NULL,
  appointment_id uuid NOT NULL UNIQUE,
  amount_due numeric(14, 2) NOT NULL CHECK (amount_due >= 0),
  FOREIGN KEY (business_unit_id, tenant_id) REFERENCES business_unit(id, tenant_id),
  FOREIGN KEY (online_booking_id, business_unit_id) REFERENCES online_booking(id, business_unit_id),
  FOREIGN KEY (appointment_id, business_unit_id) REFERENCES appointment(id, business_unit_id)
);
CREATE INDEX ON online_booking_item (online_booking_id);
ALTER TABLE online_booking_item ENABLE ROW LEVEL SECURITY;
CREATE POLICY online_booking_item_read ON online_booking_item FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'OPS'));
CREATE POLICY online_booking_item_insert ON online_booking_item FOR INSERT TO giddy_app
  WITH CHECK (tenant_id = sec.current_tenant_id() AND sec.current_user_id() = web.agent(tenant_id));
GRANT SELECT, INSERT ON online_booking_item TO giddy_app;
CREATE TRIGGER audit AFTER INSERT ON online_booking_item FOR EACH ROW EXECUTE FUNCTION sec.audit_row();

-- Run locking as the owner, like bk.pick: the online role can book resources but
-- deliberately has no permission to update their configuration.
CREATE FUNCTION web.lock_studio_resources(p_unit uuid, p_services uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM web.require_agent();
  IF NOT EXISTS (SELECT 1 FROM business_unit WHERE id = p_unit AND tenant_id = sec.current_tenant_id()
                  AND unit_type = 'content_studio' AND is_active) THEN
    RAISE EXCEPTION 'studio not found' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_unit::text, 0));
  PERFORM 1 FROM bookable_resource r WHERE r.business_unit_id = p_unit AND r.id IN
    (SELECT resource_id FROM service_resource WHERE service_id = ANY(p_services)) ORDER BY r.id FOR UPDATE;
END $$;
REVOKE ALL ON FUNCTION web.lock_studio_resources(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION web.lock_studio_resources(uuid, uuid[]) TO giddy_app;

CREATE FUNCTION web.lock_checkout_appointments(p_booking uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM web.require_agent();
  PERFORM 1 FROM appointment a JOIN online_booking_item i ON i.appointment_id = a.id
    JOIN online_booking o ON o.id = i.online_booking_id
   WHERE o.id = p_booking AND o.tenant_id = sec.current_tenant_id() ORDER BY a.id FOR UPDATE OF a;
  PERFORM 1 FROM appointment_bill b JOIN online_booking_item i ON i.appointment_id = b.appointment_id
    JOIN online_booking o ON o.id = i.online_booking_id
   WHERE o.id = p_booking AND o.tenant_id = sec.current_tenant_id() ORDER BY b.id FOR UPDATE OF b;
END $$;
REVOKE ALL ON FUNCTION web.lock_checkout_appointments(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION web.lock_checkout_appointments(uuid) TO giddy_app;

CREATE OR REPLACE FUNCTION web.set_hold(p_booking uuid, p_minutes integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o online_booking%ROWTYPE; v_until timestamptz;
BEGIN
  PERFORM web.require_agent();
  SELECT * INTO o FROM online_booking WHERE id = p_booking AND tenant_id = sec.current_tenant_id();
  v_until := CASE WHEN p_minutes IS NULL THEN NULL ELSE now() + make_interval(mins => p_minutes) END;
  UPDATE reservation SET hold_expires_at = v_until WHERE id = o.reservation_id;
  UPDATE appointment SET hold_expires_at = v_until
   WHERE id = o.appointment_id OR id IN (SELECT appointment_id FROM online_booking_item WHERE online_booking_id = o.id);
END $$;

-- Expire a checkout as a unit, including a sibling cancelled by staff. All holds
-- are released together; a late payment is recorded for refund, never rebooked.
CREATE OR REPLACE FUNCTION web.expire_holds() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o online_booking%ROWTYPE; n integer := 0; a uuid;
BEGIN
  PERFORM web.require_agent();
  FOR o IN SELECT ob.* FROM online_booking ob
             LEFT JOIN reservation r ON r.id = ob.reservation_id
             LEFT JOIN appointment ap ON ap.id = ob.appointment_id
            WHERE ob.tenant_id = sec.current_tenant_id() AND ob.payment_status = 'pending'
              AND (coalesce(r.hold_expires_at, ap.hold_expires_at) < now()
                OR EXISTS (SELECT 1 FROM online_booking_item i JOIN appointment x ON x.id = i.appointment_id
                            WHERE i.online_booking_id = ob.id AND (x.hold_expires_at < now() OR x.status <> 'booked')))
            ORDER BY ob.id FOR UPDATE OF ob SKIP LOCKED LOOP
    IF o.reservation_id IS NOT NULL AND (SELECT status FROM reservation WHERE id = o.reservation_id) = 'confirmed' THEN
      PERFORM apt.cancel(o.reservation_id, 'cancelled', 'Online payment not completed in time');
    ELSE
      FOR a IN SELECT ap.id FROM appointment ap
                WHERE (ap.id = o.appointment_id OR ap.id IN
                        (SELECT appointment_id FROM online_booking_item WHERE online_booking_id = o.id))
                  AND ap.status = 'booked' ORDER BY ap.id LOOP
        PERFORM bk.cancel(a, 'cancelled', 'Online payment not completed in time', false);
      END LOOP;
    END IF;
    UPDATE online_booking SET payment_status = 'expired' WHERE id = o.id;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
