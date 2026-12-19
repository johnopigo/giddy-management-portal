-- =====================================================================
-- 018 ORÄ Content House sales (studio point of sale)
--
--   Pricelist   backgrounds (hourly slot services, one per background), extras and
--               packages, all set by managers; seeded with placeholder prices.
--   Sales       one sale books one or more backgrounds (through bk.book, so the
--               double-booking guard is unchanged) and extras, applies a package
--               discount, and takes payment (cash, transfer, bank POS card, Paystack).
--   Refunds     requested by the desk, approved by a manager or supervisor up to 50%
--               of what was paid; above that only the System Owner. Every step is audited.
--
-- Ledger (sale revenue is recognised when sold):
--   sale      Dr 1100 Client ledger          Cr 4300 Bookings revenue, Cr 2100 VAT
--   payment   Dr 1000/1010/1020              Cr 1100
--   refund    Dr 4300 (+ 2100 VAT share)     Cr 1000/1010/1020
--   write-off Dr 4300 (+ 2100 VAT share)     Cr 1100          (cancelled sale, unpaid part)
-- =====================================================================

CREATE SCHEMA ch;
REVOKE ALL ON SCHEMA ch FROM PUBLIC;
GRANT USAGE ON SCHEMA ch TO giddy_app;

-- ---------------------------------------------------------------------
-- Refund approval: a permission, and a Supervisor role that holds it
-- ---------------------------------------------------------------------
INSERT INTO permission (code, description, data_class, access, is_read_only)
VALUES ('refunds.approve', 'Approve refunds (managers and supervisors up to 50% of what was paid; more needs the System Owner)',
        NULL, NULL, false);

INSERT INTO role (tenant_id, code, name, description, scope_level, partnership_visibility, is_restricted, partnership_only)
VALUES (NULL, 'SUPERVISOR', 'Supervisor',
        'Runs the desk on a shift: sells, takes payments and approves refunds up to 50% of what was paid.',
        'business_unit', 'none', false, false);
INSERT INTO role_permission (role_id, permission_code)
SELECT r.id, p FROM role r, unnest(ARRAY['ops.read', 'ops.write', 'fin.read', 'fin.write', 'cfg.read', 'refunds.approve']) p
 WHERE r.code = 'SUPERVISOR' AND r.tenant_id IS NULL;
INSERT INTO role_permission (role_id, permission_code)
SELECT r.id, 'refunds.approve' FROM role r WHERE r.tenant_id IS NULL AND r.code IN ('UNIT_MANAGER', 'SYSTEM_OWNER', 'BU_PARTNER');

-- ---------------------------------------------------------------------
-- Pricelist
-- ---------------------------------------------------------------------
-- A background is an hourly slot service marked for sale at the Content House desk.
ALTER TABLE bookable_service
  ADD COLUMN sales_background boolean NOT NULL DEFAULT false,
  ADD COLUMN price_confirmed  boolean NOT NULL DEFAULT true,
  ADD COLUMN is_test          boolean NOT NULL DEFAULT false,
  ADD COLUMN sort_order       integer NOT NULL DEFAULT 0;
ALTER TABLE bookable_service ADD CONSTRAINT background_is_slot CHECK (NOT sales_background OR mode = 'slot');
GRANT UPDATE (sales_background, price_confirmed, is_test, sort_order) ON bookable_service TO giddy_app;

CREATE TABLE sales_extra (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  business_unit_id  uuid NOT NULL,
  code              text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
  name              text NOT NULL CHECK (length(trim(name)) >= 2),
  description       text NOT NULL DEFAULT '',
  per_hour          boolean NOT NULL DEFAULT false,
  price             numeric(14, 2) NOT NULL CHECK (price >= 0),
  price_confirmed   boolean NOT NULL DEFAULT true,
  is_test           boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  sort_order        integer NOT NULL DEFAULT 0,
  row_version       integer NOT NULL DEFAULT 1,
  UNIQUE (business_unit_id, code),
  UNIQUE (id, business_unit_id),
  FOREIGN KEY (business_unit_id, tenant_id) REFERENCES business_unit(id, tenant_id)
);

-- A package holds several backgrounds for the same hours (the customer moves between them) at a discount.
CREATE TABLE sales_package (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  business_unit_id  uuid NOT NULL,
  code              text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{2,20}$'),
  name              text NOT NULL CHECK (length(trim(name)) >= 2),
  description       text NOT NULL DEFAULT '',
  min_backgrounds   integer NOT NULL DEFAULT 2 CHECK (min_backgrounds BETWEEN 2 AND 20),
  discount_pct      numeric(5, 2) NOT NULL CHECK (discount_pct BETWEEN 0 AND 100),
  price_confirmed   boolean NOT NULL DEFAULT true,
  is_active         boolean NOT NULL DEFAULT true,
  row_version       integer NOT NULL DEFAULT 1,
  UNIQUE (business_unit_id, code),
  UNIQUE (id, business_unit_id),
  FOREIGN KEY (business_unit_id, tenant_id) REFERENCES business_unit(id, tenant_id)
);

CREATE TRIGGER extra_version   BEFORE UPDATE ON sales_extra   FOR EACH ROW EXECUTE FUNCTION sec.bump_row_version();
CREATE TRIGGER package_version BEFORE UPDATE ON sales_package FOR EACH ROW EXECUTE FUNCTION sec.bump_row_version();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON sales_extra   FOR EACH ROW EXECUTE FUNCTION sec.audit_row();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON sales_package FOR EACH ROW EXECUTE FUNCTION sec.audit_row();

ALTER TABLE sales_extra   ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_package ENABLE ROW LEVEL SECURITY;
CREATE POLICY extra_read ON sales_extra FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id()
         AND (sec.has_scope(business_unit_id, 'OPS') OR sec.has_scope(business_unit_id, 'CFG') OR sec.has_scope(business_unit_id, 'FIN')));
CREATE POLICY extra_write ON sales_extra FOR ALL TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'CFG', true))
  WITH CHECK (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'CFG', true));
CREATE POLICY package_read ON sales_package FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id()
         AND (sec.has_scope(business_unit_id, 'OPS') OR sec.has_scope(business_unit_id, 'CFG') OR sec.has_scope(business_unit_id, 'FIN')));
CREATE POLICY package_write ON sales_package FOR ALL TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'CFG', true))
  WITH CHECK (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'CFG', true));
GRANT SELECT, INSERT ON sales_extra, sales_package TO giddy_app;
GRANT UPDATE (name, description, per_hour, price, price_confirmed, is_active, sort_order) ON sales_extra TO giddy_app;
GRANT UPDATE (name, description, min_backgrounds, discount_pct, price_confirmed, is_active) ON sales_package TO giddy_app;

-- ---------------------------------------------------------------------
-- Sales
-- ---------------------------------------------------------------------
CREATE TYPE studio_sale_status AS ENUM ('open', 'paid', 'cancelled');

CREATE TABLE studio_sale (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  business_unit_id  uuid NOT NULL,
  sale_number       text NOT NULL,
  customer_id       uuid NOT NULL,
  package_id        uuid,
  source            booking_source NOT NULL DEFAULT 'walk_in',
  background_total  numeric(14, 2) NOT NULL CHECK (background_total >= 0),
  extras_total      numeric(14, 2) NOT NULL CHECK (extras_total >= 0),
  discount_pct      numeric(5, 2) NOT NULL DEFAULT 0 CHECK (discount_pct BETWEEN 0 AND 100),
  discount_amount   numeric(14, 2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  vat_pct           numeric(5, 2) NOT NULL DEFAULT 0 CHECK (vat_pct BETWEEN 0 AND 100),
  vat_amount        numeric(14, 2) NOT NULL DEFAULT 0 CHECK (vat_amount >= 0),
  total             numeric(14, 2) NOT NULL CHECK (total >= 0),
  status            studio_sale_status NOT NULL DEFAULT 'open',
  notes             text NOT NULL DEFAULT '',
  journal_entry_id  bigint REFERENCES journal_entry(id),
  created_by        uuid NOT NULL REFERENCES app_user(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  cancelled_by      uuid REFERENCES app_user(id),
  cancelled_at      timestamptz,
  cancel_reason     text,
  UNIQUE (business_unit_id, sale_number),
  UNIQUE (id, business_unit_id),
  FOREIGN KEY (business_unit_id, tenant_id) REFERENCES business_unit(id, tenant_id),
  FOREIGN KEY (customer_id, tenant_id) REFERENCES customer(id, tenant_id),
  FOREIGN KEY (package_id, business_unit_id) REFERENCES sales_package(id, business_unit_id)
);
CREATE INDEX ON studio_sale (business_unit_id, created_at);

CREATE TABLE studio_sale_line (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id         uuid NOT NULL,
  business_unit_id  uuid NOT NULL,
  sale_id           uuid NOT NULL,
  line_type         text NOT NULL CHECK (line_type IN ('background', 'extra')),
  description       text NOT NULL,
  service_id        uuid REFERENCES bookable_service(id),
  appointment_id    uuid REFERENCES appointment(id),
  extra_id          uuid REFERENCES sales_extra(id),
  qty               numeric(10, 2) NOT NULL CHECK (qty > 0),
  unit_price        numeric(14, 2) NOT NULL CHECK (unit_price >= 0),
  amount            numeric(14, 2) NOT NULL CHECK (amount >= 0),
  FOREIGN KEY (sale_id, business_unit_id) REFERENCES studio_sale(id, business_unit_id),
  CHECK ((line_type = 'background') = (appointment_id IS NOT NULL)),
  CHECK ((line_type = 'extra') = (extra_id IS NOT NULL))
);
CREATE INDEX ON studio_sale_line (sale_id);

CREATE TYPE studio_entry_type AS ENUM ('payment', 'refund', 'writeoff');

CREATE TABLE studio_sale_entry (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id         uuid NOT NULL,
  business_unit_id  uuid NOT NULL,
  sale_id           uuid NOT NULL,
  entry_type        studio_entry_type NOT NULL,
  method            payment_method,
  channel           text NOT NULL DEFAULT 'desk' CHECK (channel IN ('desk', 'bank_pos', 'paystack')),
  amount            numeric(14, 2) NOT NULL CHECK (amount > 0),
  reference         text,
  description       text NOT NULL DEFAULT '',
  journal_entry_id  bigint REFERENCES journal_entry(id),
  posted_by         uuid NOT NULL REFERENCES app_user(id),
  posted_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (sale_id, business_unit_id) REFERENCES studio_sale(id, business_unit_id),
  CHECK ((entry_type IN ('payment', 'refund')) = (method IS NOT NULL))
);
CREATE INDEX ON studio_sale_entry (sale_id, id);
CREATE INDEX ON studio_sale_entry (business_unit_id, posted_at);
CREATE UNIQUE INDEX studio_paystack_once ON studio_sale_entry (reference) WHERE channel = 'paystack' AND entry_type = 'payment';
CREATE TRIGGER studio_sale_entry_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON studio_sale_entry
  FOR EACH STATEMENT EXECUTE FUNCTION inv.forbid_change();
CREATE TRIGGER studio_sale_line_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON studio_sale_line
  FOR EACH STATEMENT EXECUTE FUNCTION inv.forbid_change();

CREATE TYPE refund_status AS ENUM ('pending', 'approved', 'rejected');

CREATE TABLE studio_refund (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL,
  business_unit_id  uuid NOT NULL,
  sale_id           uuid NOT NULL,
  amount            numeric(14, 2) NOT NULL CHECK (amount > 0),
  method            payment_method NOT NULL,
  reason            text NOT NULL CHECK (length(trim(reason)) >= 3),
  release_bookings  boolean NOT NULL DEFAULT false,
  status            refund_status NOT NULL DEFAULT 'pending',
  pct_of_paid       numeric(6, 2),
  requested_by      uuid NOT NULL REFERENCES app_user(id),
  requested_at      timestamptz NOT NULL DEFAULT now(),
  decided_by        uuid REFERENCES app_user(id),
  decided_at        timestamptz,
  decision_note     text,
  entry_id          bigint REFERENCES studio_sale_entry(id),
  FOREIGN KEY (sale_id, business_unit_id) REFERENCES studio_sale(id, business_unit_id)
);
CREATE INDEX ON studio_refund (business_unit_id, status);

-- In-person card payments through Paystack: a payment page (link / QR) for an amount on a sale.
CREATE TYPE studio_request_status AS ENUM ('pending', 'paid', 'failed', 'expired');
CREATE TABLE studio_payment_request (
  reference         text PRIMARY KEY CHECK (reference ~ '^POS-[A-Za-z0-9_-]{8,40}$'),
  tenant_id         uuid NOT NULL,
  business_unit_id  uuid NOT NULL,
  sale_id           uuid NOT NULL,
  amount            numeric(14, 2) NOT NULL CHECK (amount > 0),
  currency          char(3) NOT NULL DEFAULT 'NGN',
  gateway           text NOT NULL,
  payment_url       text,
  status            studio_request_status NOT NULL DEFAULT 'pending',
  gateway_data      jsonb NOT NULL DEFAULT '{}',
  created_by        uuid NOT NULL REFERENCES app_user(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  paid_at           timestamptz,
  FOREIGN KEY (sale_id, business_unit_id) REFERENCES studio_sale(id, business_unit_id)
);
CREATE INDEX ON studio_payment_request (sale_id);

ALTER TABLE appointment ADD COLUMN sale_id uuid;
ALTER TABLE appointment ADD CONSTRAINT appointment_sale_fk FOREIGN KEY (sale_id, business_unit_id) REFERENCES studio_sale(id, business_unit_id);
CREATE INDEX ON appointment (sale_id) WHERE sale_id IS NOT NULL;

CREATE TRIGGER audit AFTER INSERT OR UPDATE ON studio_sale            FOR EACH ROW EXECUTE FUNCTION sec.audit_row();
CREATE TRIGGER audit AFTER INSERT ON studio_sale_line                 FOR EACH ROW EXECUTE FUNCTION sec.audit_row();
CREATE TRIGGER audit AFTER INSERT ON studio_sale_entry                FOR EACH ROW EXECUTE FUNCTION sec.audit_row();
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON studio_refund          FOR EACH ROW EXECUTE FUNCTION sec.audit_row();
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON studio_payment_request FOR EACH ROW EXECUTE FUNCTION sec.audit_row();

-- Sales are money records: finance readers of the unit see them; they change only through ch.* functions.
ALTER TABLE studio_sale            ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_sale_line       ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_sale_entry      ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_refund          ENABLE ROW LEVEL SECURITY;
ALTER TABLE studio_payment_request ENABLE ROW LEVEL SECURITY;
CREATE POLICY sale_read ON studio_sale FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'FIN'));
CREATE POLICY sale_line_read ON studio_sale_line FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'FIN'));
CREATE POLICY sale_entry_read ON studio_sale_entry FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'FIN'));
CREATE POLICY refund_read ON studio_refund FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'FIN'));
CREATE POLICY request_read ON studio_payment_request FOR SELECT TO giddy_app
  USING (tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'FIN'));
GRANT SELECT ON studio_sale, studio_sale_line, studio_sale_entry, studio_refund, studio_payment_request TO giddy_app;

-- ---------------------------------------------------------------------
-- Money helpers
-- ---------------------------------------------------------------------
CREATE FUNCTION ch.sum_of(p_sale uuid, p_type studio_entry_type) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(amount), 0) FROM studio_sale_entry WHERE sale_id = p_sale AND entry_type = p_type
$$;

-- What the customer still owes: the total less payments and anything written off (refunds do not add to it).
CREATE FUNCTION ch.balance_due(p_sale uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.total - ch.sum_of(s.id, 'payment') - ch.sum_of(s.id, 'writeoff') FROM studio_sale s WHERE s.id = p_sale
$$;

CREATE FUNCTION ch.refresh_status(p_sale uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE studio_sale s SET status = CASE WHEN ch.balance_due(s.id) <= 0 THEN 'paid' ELSE 'open' END::studio_sale_status
   WHERE s.id = p_sale AND s.status <> 'cancelled'
     AND s.status IS DISTINCT FROM (CASE WHEN ch.balance_due(s.id) <= 0 THEN 'paid' ELSE 'open' END)::studio_sale_status
$$;

-- Locks a sale for a money action. Needs FIN write in its unit.
CREATE FUNCTION ch.lock_sale(p_sale uuid) RETURNS studio_sale
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s studio_sale%ROWTYPE;
BEGIN
  SELECT * INTO s FROM studio_sale WHERE id = p_sale AND tenant_id = sec.current_tenant_id() FOR UPDATE;
  IF NOT FOUND OR NOT sec.has_scope(s.business_unit_id, 'FIN') THEN
    RAISE EXCEPTION 'sale not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT sec.has_scope(s.business_unit_id, 'FIN', true) THEN
    RAISE EXCEPTION 'you cannot take payments in this unit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN s;
END $$;

-- Splits an amount taken back off a sale into revenue and its VAT share (VAT is 0 while ORA is not VAT-registered).
CREATE FUNCTION ch.reverse_lines(s studio_sale, p_amount numeric, p_credit_code text) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('code', '4300', 'debit', p_amount - CASE WHEN s.total > 0 THEN round(p_amount * s.vat_amount / s.total, 2) ELSE 0 END),
    jsonb_build_object('code', '2100', 'debit', CASE WHEN s.total > 0 THEN round(p_amount * s.vat_amount / s.total, 2) ELSE 0 END),
    jsonb_build_object('code', p_credit_code, 'credit', p_amount))
$$;

-- p_channel: 'desk' (cash / transfer), 'bank_pos' (card on a bank terminal, slip reference), 'paystack'.
CREATE FUNCTION ch.add_payment(p_sale uuid, p_method payment_method, p_amount numeric, p_reference text, p_channel text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s studio_sale%ROWTYPE; v_je bigint; v_id bigint; v_due numeric;
BEGIN
  s := ch.lock_sale(p_sale);
  IF s.status = 'cancelled' THEN RAISE EXCEPTION 'this sale was cancelled' USING ERRCODE = 'check_violation'; END IF;
  IF p_method IS NULL OR p_method::text NOT IN ('cash', 'card', 'transfer') THEN
    RAISE EXCEPTION 'choose cash, card or transfer' USING ERRCODE = 'check_violation';
  END IF;
  IF coalesce(p_channel, 'desk') NOT IN ('desk', 'bank_pos', 'paystack') THEN
    RAISE EXCEPTION 'unknown payment channel' USING ERRCODE = 'check_violation';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'enter an amount above zero' USING ERRCODE = 'check_violation'; END IF;
  p_amount := round(p_amount, 2);
  v_due := ch.balance_due(s.id);
  IF p_amount > v_due THEN
    RAISE EXCEPTION 'that is more than the customer owes (% at most)', greatest(v_due, 0) USING ERRCODE = 'check_violation';
  END IF;
  IF p_channel = 'bank_pos' AND coalesce(trim(p_reference), '') = '' THEN
    RAISE EXCEPTION 'enter the slip reference from the POS terminal' USING ERRCODE = 'check_violation';
  END IF;
  v_je := fin.post_entry(s.business_unit_id, current_date, 'studio_sale', s.id::text, 'Payment · ' || s.sale_number,
    jsonb_build_array(jsonb_build_object('code', fin.method_account(p_method), 'debit', p_amount),
                      jsonb_build_object('code', '1100', 'credit', p_amount)));
  INSERT INTO studio_sale_entry (tenant_id, business_unit_id, sale_id, entry_type, method, channel, amount, reference, description,
                                 journal_entry_id, posted_by)
  VALUES (s.tenant_id, s.business_unit_id, s.id, 'payment', p_method, coalesce(p_channel, 'desk'), p_amount,
          nullif(trim(coalesce(p_reference, '')), ''),
          CASE coalesce(p_channel, 'desk') WHEN 'paystack' THEN 'Card (Paystack)' WHEN 'bank_pos' THEN 'Card (bank POS)'
               ELSE initcap(p_method::text) END,
          v_je, sec.current_user_id())
  RETURNING id INTO v_id;
  PERFORM ch.refresh_status(s.id);
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------------
-- Selling
-- ---------------------------------------------------------------------
-- p_backgrounds: [{"serviceId": uuid, "startsAt": timestamptz, "hours": n}]
-- p_extras:      [{"extraId": uuid, "qty": n}]           (qty = hours for per-hour extras)
-- p_payments:    [{"method": "cash"|"card"|"transfer", "amount": n, "reference": text?, "channel": "desk"|"bank_pos"}]
-- Every background is booked through bk.book (row locks + the exclusion constraint), all or nothing.
CREATE FUNCTION ch.create_sale(p_bu uuid, p_customer uuid, p_package uuid, p_backgrounds jsonb, p_extras jsonb,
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
BEGIN
  SELECT * INTO bu FROM business_unit WHERE id = p_bu AND tenant_id = sec.current_tenant_id();
  IF NOT FOUND OR NOT sec.has_scope(p_bu, 'FIN') THEN RAISE EXCEPTION 'business unit not found' USING ERRCODE = 'no_data_found'; END IF;
  IF bu.unit_type <> 'content_studio' THEN
    RAISE EXCEPTION 'Content House sales are for the content studio' USING ERRCODE = 'check_violation';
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

  IF p_package IS NOT NULL THEN v_disc := round(v_bg_sum * pk.discount_pct / 100, 2); END IF;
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
         discount_pct = CASE WHEN p_package IS NOT NULL THEN pk.discount_pct ELSE 0 END, discount_amount = v_disc,
         vat_pct = v_vatpct, vat_amount = v_vat, total = v_total, journal_entry_id = v_je
   WHERE id = v_sale;

  FOR v_p IN SELECT * FROM jsonb_array_elements(coalesce(p_payments, '[]')) LOOP
    PERFORM ch.add_payment(v_sale, (v_p ->> 'method')::payment_method, (v_p ->> 'amount')::numeric, v_p ->> 'reference',
                           coalesce(v_p ->> 'channel', CASE WHEN v_p ->> 'method' = 'card' THEN 'bank_pos' ELSE 'desk' END));
  END LOOP;
  PERFORM ch.refresh_status(v_sale);
  RETURN v_sale;
END $$;

-- ---------------------------------------------------------------------
-- Cancelling and refunds
-- ---------------------------------------------------------------------
-- Releases the sale's backgrounds that have not started, and writes off anything still owed.
CREATE FUNCTION ch.release(s studio_sale, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a uuid; v_due numeric; v_je bigint;
BEGIN
  PERFORM set_config('ch.sale_op', 'on', true);
  FOR a IN SELECT id FROM appointment WHERE sale_id = s.id AND status = 'booked' ORDER BY starts_at LOOP
    PERFORM bk.cancel(a, 'cancelled', p_reason, false);
  END LOOP;
  PERFORM set_config('ch.sale_op', '', true);
  v_due := ch.balance_due(s.id);
  IF v_due > 0 THEN
    v_je := fin.post_entry(s.business_unit_id, current_date, 'studio_sale', s.id::text, 'Cancelled · ' || s.sale_number,
                           ch.reverse_lines(s, v_due, '1100'));
    INSERT INTO studio_sale_entry (tenant_id, business_unit_id, sale_id, entry_type, amount, description, journal_entry_id, posted_by)
    VALUES (s.tenant_id, s.business_unit_id, s.id, 'writeoff', v_due, 'Not collected: sale cancelled', v_je, sec.current_user_id());
  END IF;
  UPDATE studio_sale SET status = 'cancelled', cancelled_by = sec.current_user_id(), cancelled_at = now(),
         cancel_reason = p_reason WHERE id = s.id;
END $$;

-- Cancels a sale on which no money is held (nothing paid, or everything paid already refunded).
-- Money still held must go through a refund (with approval), or p_keep_paid keeps it as a cancellation fee.
CREATE FUNCTION ch.cancel_sale(p_sale uuid, p_reason text, p_keep_paid boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s studio_sale%ROWTYPE; v_held numeric;
BEGIN
  s := ch.lock_sale(p_sale);
  IF s.status = 'cancelled' THEN RAISE EXCEPTION 'this sale is already cancelled' USING ERRCODE = 'check_violation'; END IF;
  IF coalesce(trim(p_reason), '') = '' THEN RAISE EXCEPTION 'give a reason for cancelling' USING ERRCODE = 'check_violation'; END IF;
  IF NOT sec.has_scope(s.business_unit_id, 'OPS', true) THEN
    RAISE EXCEPTION 'you cannot release bookings in this unit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_held := ch.sum_of(s.id, 'payment') - ch.sum_of(s.id, 'refund');
  IF v_held > 0 AND NOT coalesce(p_keep_paid, false) THEN
    RAISE EXCEPTION 'the customer has paid % on this sale: request a refund, or keep it as a cancellation fee', v_held
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM studio_refund WHERE sale_id = s.id AND status = 'pending') THEN
    RAISE EXCEPTION 'a refund on this sale is waiting for approval' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM ch.release(s, trim(p_reason));
END $$;

CREATE FUNCTION ch.is_system_owner() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT sec.has_perm('roles.assign_restricted')
$$;

-- What managers and supervisors may approve, as a percentage of what the customer has paid.
-- Fixed (not a unit setting) so that the managers it limits cannot raise it themselves.
CREATE FUNCTION ch.refund_cap_pct(p_bu uuid) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT 50::numeric
$$;

-- Tells everyone who can approve refunds in the unit (managers, supervisors, the System Owner).
CREATE FUNCTION ch.notify_approvers(p_bu uuid, p_title text, p_body text, p_link text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO notification (tenant_id, user_id, business_unit_id, kind, title, body, link)
  SELECT DISTINCT u.tenant_id, u.id, p_bu, 'refund', p_title, coalesce(p_body, ''), p_link
    FROM user_role_assignment a JOIN role_permission rp ON rp.role_id = a.role_id AND rp.permission_code = 'refunds.approve'
    JOIN app_user u ON u.id = a.user_id AND u.is_active AND NOT u.is_system
    JOIN business_unit bu ON bu.id = p_bu
   WHERE a.status = 'active' AND a.tenant_id = bu.tenant_id
     AND (a.business_unit_id = p_bu OR (a.business_unit_id IS NULL AND bu.management_model = 'owner'))
     AND u.id IS DISTINCT FROM sec.current_user_id()
$$;

CREATE FUNCTION ch.request_refund(p_sale uuid, p_amount numeric, p_method payment_method, p_reason text, p_release boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s studio_sale%ROWTYPE; v_paid numeric; v_room numeric; v_id uuid;
BEGIN
  s := ch.lock_sale(p_sale);
  IF s.status = 'cancelled' THEN RAISE EXCEPTION 'this sale was cancelled' USING ERRCODE = 'check_violation'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN RAISE EXCEPTION 'enter an amount above zero' USING ERRCODE = 'check_violation'; END IF;
  IF p_method IS NULL OR p_method::text NOT IN ('cash', 'card', 'transfer') THEN
    RAISE EXCEPTION 'choose how the money goes back: cash, card or transfer' USING ERRCODE = 'check_violation';
  END IF;
  IF coalesce(length(trim(p_reason)), 0) < 3 THEN RAISE EXCEPTION 'give a reason for the refund' USING ERRCODE = 'check_violation'; END IF;
  p_amount := round(p_amount, 2);
  v_paid := ch.sum_of(s.id, 'payment');
  v_room := v_paid - ch.sum_of(s.id, 'refund')
          - coalesce((SELECT sum(amount) FROM studio_refund WHERE sale_id = s.id AND status = 'pending'), 0);
  IF p_amount > v_room THEN
    RAISE EXCEPTION 'you can refund at most % on this sale', greatest(v_room, 0) USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO studio_refund (tenant_id, business_unit_id, sale_id, amount, method, reason, release_bookings, pct_of_paid, requested_by)
  VALUES (s.tenant_id, s.business_unit_id, s.id, p_amount, p_method, trim(p_reason), coalesce(p_release, false),
          round((ch.sum_of(s.id, 'refund') + p_amount) * 100 / nullif(v_paid, 0), 2), sec.current_user_id())
  RETURNING id INTO v_id;
  PERFORM ch.notify_approvers(s.business_unit_id, 'Refund waiting for approval',
    s.sale_number || ': ' || to_char(p_amount, 'FM999,999,999,990.00') || ' (' || trim(p_reason) || ')',
    '/content-house/' || s.business_unit_id || '/sales/' || s.id);
  RETURN v_id;
END $$;

-- Approves (paying the money back and, if asked, releasing the bookings) or rejects a refund request.
-- Managers and supervisors (refunds.approve) approve up to the cap (50% of what was paid, counting
-- earlier refunds on the sale); above it only the System Owner. Nobody approves their own request,
-- except the System Owner.
CREATE FUNCTION ch.decide_refund(p_refund uuid, p_approve boolean, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r studio_refund%ROWTYPE; s studio_sale%ROWTYPE; v_paid numeric; v_pct numeric; v_je bigint; v_entry bigint; v_owner boolean;
BEGIN
  SELECT * INTO r FROM studio_refund WHERE id = p_refund AND tenant_id = sec.current_tenant_id();
  IF NOT FOUND OR NOT sec.has_scope(r.business_unit_id, 'FIN') THEN RAISE EXCEPTION 'refund not found' USING ERRCODE = 'no_data_found'; END IF;
  SELECT * INTO s FROM studio_sale WHERE id = r.sale_id FOR UPDATE;
  SELECT * INTO r FROM studio_refund WHERE id = p_refund FOR UPDATE;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'this refund was already %', r.status USING ERRCODE = 'check_violation'; END IF;
  v_owner := ch.is_system_owner();
  IF NOT (v_owner OR sec.has_perm('refunds.approve', r.business_unit_id)) THEN
    RAISE EXCEPTION 'refunds are approved by a manager or supervisor' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.requested_by = sec.current_user_id() AND NOT v_owner THEN
    RAISE EXCEPTION 'someone else must approve your own refund request' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT coalesce(p_approve, false) THEN
    IF coalesce(trim(p_note), '') = '' THEN RAISE EXCEPTION 'say why the refund is rejected' USING ERRCODE = 'check_violation'; END IF;
    UPDATE studio_refund SET status = 'rejected', decided_by = sec.current_user_id(), decided_at = now(), decision_note = trim(p_note)
     WHERE id = r.id;
    PERFORM sec.notify_user(r.requested_by, r.business_unit_id, 'refund', 'Refund rejected', s.sale_number || ': ' || trim(p_note),
                            '/content-house/' || s.business_unit_id || '/sales/' || s.id);
    RETURN;
  END IF;

  IF NOT sec.has_scope(r.business_unit_id, 'FIN', true) AND NOT v_owner THEN
    RAISE EXCEPTION 'you cannot pay money out in this unit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_paid := ch.sum_of(s.id, 'payment');
  IF r.amount > v_paid - ch.sum_of(s.id, 'refund') THEN
    RAISE EXCEPTION 'only % is left to refund on this sale', v_paid - ch.sum_of(s.id, 'refund') USING ERRCODE = 'check_violation';
  END IF;
  v_pct := round((ch.sum_of(s.id, 'refund') + r.amount) * 100 / nullif(v_paid, 0), 2);
  IF v_pct > ch.refund_cap_pct(r.business_unit_id) AND NOT v_owner THEN
    RAISE EXCEPTION 'this refund takes the total refunded to % of what was paid; above % only the System Owner can approve it',
      to_char(v_pct, 'FM990.##') || '%', to_char(ch.refund_cap_pct(r.business_unit_id), 'FM990.##') || '%'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  v_je := fin.post_entry(s.business_unit_id, current_date, 'studio_sale', s.id::text, 'Refund · ' || s.sale_number,
                         ch.reverse_lines(s, r.amount, fin.method_account(r.method)));
  INSERT INTO studio_sale_entry (tenant_id, business_unit_id, sale_id, entry_type, method, amount, description, journal_entry_id, posted_by)
  VALUES (s.tenant_id, s.business_unit_id, s.id, 'refund', r.method, r.amount, 'Refund: ' || r.reason, v_je, sec.current_user_id())
  RETURNING id INTO v_entry;
  UPDATE studio_refund SET status = 'approved', decided_by = sec.current_user_id(), decided_at = now(),
         decision_note = nullif(trim(coalesce(p_note, '')), ''), pct_of_paid = v_pct, entry_id = v_entry
   WHERE id = r.id;
  IF r.release_bookings AND s.status <> 'cancelled' THEN
    PERFORM ch.release(s, 'Refunded: ' || r.reason);
  END IF;
  PERFORM sec.notify_user(r.requested_by, r.business_unit_id, 'refund', 'Refund approved',
                          s.sale_number || ': ' || to_char(r.amount, 'FM999,999,999,990.00'),
                          '/content-house/' || s.business_unit_id || '/sales/' || s.id);
END $$;

-- ---------------------------------------------------------------------
-- Paystack payment pages for a sale
-- ---------------------------------------------------------------------
CREATE FUNCTION ch.start_request(p_sale uuid, p_amount numeric, p_reference text, p_gateway text, p_minutes integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s studio_sale%ROWTYPE; v_due numeric;
BEGIN
  s := ch.lock_sale(p_sale);
  IF s.status <> 'open' THEN RAISE EXCEPTION 'nothing is owed on this sale' USING ERRCODE = 'check_violation'; END IF;
  v_due := ch.balance_due(s.id);
  IF p_amount IS NULL OR p_amount <= 0 OR round(p_amount, 2) > v_due THEN
    RAISE EXCEPTION 'the amount must be above zero and at most %', v_due USING ERRCODE = 'check_violation';
  END IF;
  UPDATE studio_payment_request SET status = 'expired' WHERE sale_id = s.id AND status = 'pending';
  INSERT INTO studio_payment_request (reference, tenant_id, business_unit_id, sale_id, amount, gateway, created_by, expires_at)
  VALUES (p_reference, s.tenant_id, s.business_unit_id, s.id, round(p_amount, 2), p_gateway, sec.current_user_id(),
          now() + make_interval(mins => coalesce(p_minutes, 30)));
END $$;

CREATE FUNCTION ch.set_request_url(p_reference text, p_url text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE studio_payment_request SET payment_url = p_url
   WHERE reference = p_reference AND tenant_id = sec.current_tenant_id() AND sec.has_scope(business_unit_id, 'FIN', true)
$$;

-- Applies a gateway result (idempotent). Run by staff ("check payment") or the webhook (system account).
-- A payment the sale can no longer take (already paid at the desk, cancelled, wrong amount) is kept on
-- record and the unit's finance staff are told to refund it from the Paystack dashboard.
CREATE FUNCTION ch.apply_gateway_result(p_reference text, p_status text, p_amount numeric, p_currency text) RETURNS text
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
  RETURN 'paid';
END $$;

-- Which tenant a POS payment reference belongs to (for the webhook and the public "paid" page).
CREATE FUNCTION ch.resolve_payment(p_reference text, OUT tenant_id uuid, OUT agent_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT q.tenant_id, web.agent(q.tenant_id) FROM studio_payment_request q WHERE q.reference = p_reference
$$;

-- What the customer's phone may show about a POS payment page: no names, just the amount and status.
CREATE FUNCTION ch.public_payment(p_reference text)
RETURNS TABLE (amount numeric, currency char(3), status studio_request_status, sale_number text, unit_name text, gateway_data jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT q.amount, q.currency, q.status, s.sale_number, bu.name, q.gateway_data
    FROM studio_payment_request q JOIN studio_sale s ON s.id = q.sale_id JOIN business_unit bu ON bu.id = q.business_unit_id
   WHERE q.reference = p_reference
$$;

-- Test gateway only: records the outcome chosen on the test payment page.
CREATE FUNCTION ch.set_test_outcome(p_reference text, p_outcome text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE studio_payment_request
     SET gateway_data = jsonb_set(gateway_data, '{test_outcomes}', coalesce(gateway_data -> 'test_outcomes', '{}') || jsonb_build_object(p_reference, p_outcome))
   WHERE reference = p_reference AND gateway = 'test' AND p_outcome IN ('success', 'failed')
$$;

-- ---------------------------------------------------------------------
-- The booking engine and sales: a background sold at the desk is paid on its sale,
-- not on the appointment's own bill, and changes to it go through the sale.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION bk.appointment_deposit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.deposit_due := CASE WHEN NEW.sale_id IS NOT NULL THEN 0
                          ELSE round(NEW.price * (SELECT deposit_pct FROM bookable_service WHERE id = NEW.service_id) / 100, 2) END;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION bk.lock_bill(p_appt uuid) RETURNS appointment_bill
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b appointment_bill%ROWTYPE; v_sale text;
BEGIN
  SELECT bl.* INTO b FROM appointment_bill bl JOIN appointment a ON a.id = bl.appointment_id
   WHERE bl.appointment_id = p_appt AND a.tenant_id = sec.current_tenant_id() FOR UPDATE OF bl;
  IF NOT FOUND OR NOT sec.has_scope(b.business_unit_id, 'FIN') THEN
    RAISE EXCEPTION 'bill not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT sec.has_scope(b.business_unit_id, 'FIN', true) THEN
    RAISE EXCEPTION 'you cannot take payments in this unit' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.sale_number INTO v_sale FROM appointment a JOIN studio_sale s ON s.id = a.sale_id WHERE a.id = p_appt;
  IF v_sale IS NOT NULL THEN
    RAISE EXCEPTION 'this booking was sold on %: take payments and refunds on the sale', v_sale USING ERRCODE = 'check_violation';
  END IF;
  IF b.status <> 'open' THEN RAISE EXCEPTION 'this bill is closed' USING ERRCODE = 'check_violation'; END IF;
  RETURN b;
END $$;

CREATE OR REPLACE FUNCTION bk.expected_total(p_appt uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN a.status = 'completed' OR a.sale_id IS NOT NULL THEN 0 ELSE bk.gross(a.business_unit_id, a.price) END
       + coalesce((SELECT sum(e.amount) FROM bill_entry e
                    WHERE e.bill_id = b.id AND e.entry_type NOT IN ('payment', 'refund')), 0)
    FROM appointment a JOIN appointment_bill b ON b.appointment_id = a.id WHERE a.id = p_appt
$$;

-- Completing: a sold background was charged on its sale already.
CREATE OR REPLACE FUNCTION bk.complete(p_appt uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a appointment%ROWTYPE; s bookable_service%ROWTYPE; v_bill uuid;
BEGIN
  a := bk.lock_appointment(p_appt);
  IF a.status <> 'checked_in' THEN
    RAISE EXCEPTION 'check the guest in first' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO s FROM bookable_service WHERE id = a.service_id;
  IF now() < a.ends_at THEN
    UPDATE appointment_resource
       SET during = tstzrange(lower(during), greatest(now(), a.starts_at) + make_interval(mins => s.buffer_min))
     WHERE appointment_id = a.id AND is_active
       AND greatest(now(), a.starts_at) + make_interval(mins => s.buffer_min) > lower(during);
  END IF;
  UPDATE appointment SET status = 'completed', completed_by = sec.current_user_id(), completed_at = now(),
         row_version = row_version + 1 WHERE id = a.id;
  SELECT id INTO v_bill FROM appointment_bill WHERE appointment_id = a.id FOR UPDATE;
  IF a.price > 0 AND a.sale_id IS NULL THEN
    PERFORM bk.post_charge(v_bill, 'booking',
      s.name || CASE WHEN a.slots > 1 THEN ' × ' || a.slots ELSE '' END || ' · ' || a.booking_ref, a.price, '4300');
  END IF;
  PERFORM bk.maybe_close(v_bill);
END $$;

-- Cancelling a sold background goes through its sale (refund or cancel), so the money follows.
CREATE OR REPLACE FUNCTION bk.cancel(p_appt uuid, p_action text, p_reason text, p_keep_deposit boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a appointment%ROWTYPE; b appointment_bill%ROWTYPE; v_bal numeric; v_je bigint;
BEGIN
  a := bk.lock_appointment(p_appt);
  IF p_action NOT IN ('cancelled', 'no_show') THEN RAISE EXCEPTION 'unknown action' USING ERRCODE = 'check_violation'; END IF;
  IF a.sale_id IS NOT NULL AND p_action = 'cancelled' AND coalesce(current_setting('ch.sale_op', true), '') <> 'on' THEN
    RAISE EXCEPTION 'this booking was sold at the Content House desk: cancel or refund it on its sale (%)',
      (SELECT sale_number FROM studio_sale WHERE id = a.sale_id) USING ERRCODE = 'check_violation';
  END IF;
  IF a.status <> 'booked' THEN
    RAISE EXCEPTION 'only a booked appointment can be %', replace(p_action, '_', '-') USING ERRCODE = 'check_violation';
  END IF;
  IF p_action = 'no_show' AND now() < a.starts_at THEN
    RAISE EXCEPTION 'a guest can only be a no-show after the start time' USING ERRCODE = 'check_violation';
  END IF;
  IF p_action = 'cancelled' AND coalesce(trim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'give a reason for cancelling' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO b FROM appointment_bill WHERE appointment_id = a.id FOR UPDATE;
  v_bal := bk.bill_balance(b.id);
  IF v_bal <> 0 AND NOT sec.has_scope(a.business_unit_id, 'FIN', true) THEN
    RAISE EXCEPTION 'this booking has money on its bill; ask someone who takes payments' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_bal > 0 THEN
    RAISE EXCEPTION 'settle the bill first (% owed): take payment or remove the add-ons', v_bal USING ERRCODE = 'check_violation';
  END IF;
  IF v_bal < 0 AND NOT coalesce(p_keep_deposit, false) THEN
    RAISE EXCEPTION 'refund the deposit (%) first, or keep it as a cancellation fee', -v_bal USING ERRCODE = 'check_violation';
  END IF;

  UPDATE appointment_resource SET is_active = false WHERE appointment_id = a.id;
  UPDATE appointment SET status = p_action::appointment_status, cancelled_by = sec.current_user_id(), cancelled_at = now(),
         cancel_reason = nullif(trim(coalesce(p_reason, '')), ''), row_version = row_version + 1
   WHERE id = a.id;
  IF v_bal < 0 THEN
    v_je := fin.post_entry(a.business_unit_id, current_date, 'appointment_bill', b.id::text,
      CASE p_action WHEN 'no_show' THEN 'No-show fee · ' ELSE 'Cancellation fee · ' END || a.booking_ref, jsonb_build_array(
        jsonb_build_object('code', '1100', 'debit', -v_bal),
        jsonb_build_object('code', '4300', 'credit', -v_bal)));
    INSERT INTO bill_entry (tenant_id, business_unit_id, bill_id, entry_type, description, amount, journal_entry_id, posted_by)
    VALUES (b.tenant_id, b.business_unit_id, b.id, 'fee',
            CASE p_action WHEN 'no_show' THEN 'No-show fee (deposit kept)' ELSE 'Cancellation fee (deposit kept)' END,
            -v_bal, v_je, sec.current_user_id());
  END IF;
  PERFORM bk.maybe_close(b.id);
  IF p_action = 'cancelled' THEN PERFORM bk.notify_staff(a.id, 'Booking cancelled'); END IF;
END $$;

-- Extra hours on a sold background are sold as a new sale (so they are paid for).
CREATE OR REPLACE FUNCTION bk.extend(p_appt uuid, p_extra integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a      appointment%ROWTYPE;
  s      bookable_service%ROWTYPE;
  v_end  timestamptz;
  r      record;
BEGIN
  a := bk.lock_appointment(p_appt);
  IF a.sale_id IS NOT NULL THEN
    RAISE EXCEPTION 'this booking was sold at the Content House desk: sell the extra hours as a new sale from its end time'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO s FROM bookable_service WHERE id = a.service_id;
  IF s.mode <> 'slot' THEN RAISE EXCEPTION 'only hires by the slot can be extended; move the booking instead' USING ERRCODE = 'check_violation'; END IF;
  IF a.status NOT IN ('booked', 'checked_in') THEN
    RAISE EXCEPTION 'this booking cannot be extended (it is %)', replace(a.status::text, '_', ' ') USING ERRCODE = 'check_violation';
  END IF;
  IF p_extra IS NULL OR p_extra < 1 THEN RAISE EXCEPTION 'add at least one slot' USING ERRCODE = 'check_violation'; END IF;
  IF a.slots + p_extra > s.max_slots THEN
    RAISE EXCEPTION '% can be booked for at most % slots', s.name, s.max_slots USING ERRCODE = 'check_violation';
  END IF;
  v_end := a.ends_at + make_interval(mins => s.duration_min * p_extra);
  PERFORM 1 FROM bookable_resource WHERE id IN (SELECT resource_id FROM appointment_resource WHERE appointment_id = a.id AND is_active)
   ORDER BY id FOR UPDATE;
  FOR r IN SELECT ar.resource_id, br.name FROM appointment_resource ar JOIN bookable_resource br ON br.id = ar.resource_id
            WHERE ar.appointment_id = a.id AND ar.is_active LOOP
    IF NOT bk.resource_free(r.resource_id, a.starts_at, v_end, tstzrange(a.starts_at, v_end + make_interval(mins => s.buffer_min)), a.id) THEN
      RAISE EXCEPTION '% is not free until %', r.name, bk.local_label(a.business_unit_id, v_end) USING ERRCODE = 'GD409';
    END IF;
  END LOOP;
  UPDATE appointment_resource SET during = tstzrange(a.starts_at, v_end + make_interval(mins => s.buffer_min))
   WHERE appointment_id = a.id AND is_active;
  UPDATE appointment SET ends_at = v_end, slots = a.slots + p_extra, price = s.price * (a.slots + p_extra),
         row_version = row_version + 1 WHERE id = a.id;
  PERFORM bk.notify_staff(a.id, 'Booking extended');
END $$;

-- Moving a sold background keeps its hours (the sale was priced for them).
CREATE OR REPLACE FUNCTION bk.reschedule(p_appt uuid, p_start timestamptz, p_slots integer, p_preferred jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a       appointment%ROWTYPE;
  s       bookable_service%ROWTYPE;
  v_end   timestamptz;
  v_pick  jsonb;
  v_slots integer;
BEGIN
  a := bk.lock_appointment(p_appt);
  IF a.status <> 'booked' THEN
    RAISE EXCEPTION 'only a booked appointment can be moved (this one is %)', replace(a.status::text, '_', ' ') USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO s FROM bookable_service WHERE id = a.service_id;
  v_slots := coalesce(p_slots, a.slots);
  IF a.sale_id IS NOT NULL AND v_slots <> a.slots THEN
    RAISE EXCEPTION 'this booking was sold for % hours: it can be moved, but its length stays', a.slots USING ERRCODE = 'check_violation';
  END IF;
  v_end := bk.check_time(s, p_start, v_slots);
  v_pick := bk.pick(s.id, p_start, v_end, coalesce(p_preferred, '{}'), a.id, true);
  IF v_pick ? 'missing' THEN PERFORM bk.raise_unavailable(s, p_start, v_pick); END IF;
  DELETE FROM appointment_resource WHERE appointment_id = a.id;
  PERFORM bk.hold(a.id, a.business_unit_id, s, p_start, v_end, v_pick -> 'picks');
  UPDATE appointment SET starts_at = p_start, ends_at = v_end, slots = v_slots,
         price = CASE WHEN v_slots = a.slots THEN a.price ELSE s.price * v_slots END,
         row_version = row_version + 1
   WHERE id = a.id;
  PERFORM bk.notify_staff(a.id, 'Booking moved');
END $$;

-- ---------------------------------------------------------------------
-- Seed: the Content House pricelist (placeholder prices, flagged until a manager confirms them),
-- no VAT (ORA is not VAT-registered), and a ₦200 test item for checking live Paystack payments.
-- ---------------------------------------------------------------------
-- Seeds a Content House unit's pricelist (idempotent). Called below for existing units; the platform
-- (owner connection) can call it for a unit created later.
CREATE FUNCTION ch.seed_pricelist(p_bu uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  bu    business_unit%ROWTYPE;
  bg    record;
  v_res uuid;
  v_svc uuid;
BEGIN
  SELECT * INTO bu FROM business_unit WHERE id = p_bu AND unit_type = 'content_studio';
  IF NOT FOUND THEN RETURN; END IF;
  FOR bg IN SELECT * FROM (VALUES
      (1, 'BG1', 'Studio White (cyclorama)', 20000::numeric, 'Infinity white wall for product, fashion and clean shots.'),
      (2, 'BG2', 'Pink Lounge',              15000, 'Soft pink set with sofa: lifestyle, beauty, talk content.'),
      (3, 'BG3', 'Black Luxe',               15000, 'Dark luxury set for moody portraits and night looks.'),
      (4, 'BG4', 'Boho Living Room',         15000, 'Warm living-room set for vlogs, interviews and reviews.'),
      (5, 'BG5', 'Green Screen',             20000, 'Chroma green wall and floor for keyed backgrounds.'),
      (6, 'BG6', 'Podcast Corner',           25000, 'Two-seat podcast set with desk and acoustic panels.')) AS t(n, code, name, price, descr) LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM bookable_service WHERE business_unit_id = bu.id AND code = bg.code)
               OR EXISTS (SELECT 1 FROM bookable_resource WHERE business_unit_id = bu.id AND name = bg.name);
    INSERT INTO bookable_resource (tenant_id, business_unit_id, kind, name)
    VALUES (bu.tenant_id, bu.id, 'booth', bg.name) RETURNING id INTO v_res;
    INSERT INTO resource_hours (resource_id, business_unit_id, weekday, opens, closes)
    SELECT v_res, bu.id, d, time '08:00', time '22:00' FROM generate_series(1, 7) d;
    INSERT INTO bookable_service (tenant_id, business_unit_id, code, name, description, mode, duration_min, buffer_min,
                                  min_slots, max_slots, price, deposit_pct, online_bookable, is_active,
                                  sales_background, price_confirmed, sort_order)
    VALUES (bu.tenant_id, bu.id, bg.code, bg.name, bg.descr, 'slot', 60, 0, 1, 12, bg.price, 0, false, true, true, false, bg.n)
    RETURNING id INTO v_svc;
    INSERT INTO service_resource (tenant_id, service_id, resource_id, business_unit_id, role)
    VALUES (bu.tenant_id, v_svc, v_res, bu.id, 'background');
  END LOOP;

  -- Seeded prices are placeholders to confirm (price_confirmed false), except the test item.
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
  VALUES (bu.tenant_id, bu.id, 'MULTI', 'Multi-background package',
          'Two or more backgrounds held for the same hours; the customer moves between them. Each background is priced separately, then 5% off.',
          2, 5, true)
  ON CONFLICT (business_unit_id, code) DO NOTHING;

  INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
  VALUES (bu.tenant_id, bu.id, 'sales.receipt_footer',
          to_jsonb('Thank you for creating with ORÄ Content House. Bookings can be moved up to 24 hours before the start time.'::text))
  ON CONFLICT (business_unit_id, key) DO NOTHING;

  -- ORA is not VAT-registered: no VAT (and no service charge) on Content House sales and bookings.
  -- Both stay settings (Pricelist > Receipt and tax) for when that changes. Only run at setup.
  INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value)
  SELECT bu.tenant_id, bu.id, k, '0'::jsonb FROM unnest(ARRAY['tax.vat_pct', 'charges.service_pct']) k
  ON CONFLICT (business_unit_id, key) DO UPDATE SET value = EXCLUDED.value;
END $$;

-- Spa: a ₦200, 15-minute test treatment (100% deposit, bookable online) for the live Paystack check,
-- on its own test room so it never blocks a real therapist or room. Switch both off after the test.
CREATE FUNCTION ch.seed_spa_test(p_bu uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE bu business_unit%ROWTYPE; v_res uuid; v_svc uuid;
BEGIN
  SELECT * INTO bu FROM business_unit WHERE id = p_bu AND unit_type = 'spa';
  IF NOT FOUND OR EXISTS (SELECT 1 FROM bookable_service WHERE business_unit_id = bu.id AND code = 'TEST200') THEN RETURN; END IF;
  SELECT id INTO v_res FROM bookable_resource WHERE business_unit_id = bu.id AND name = 'TEST: Paystack check room';
  IF v_res IS NULL THEN
    INSERT INTO bookable_resource (tenant_id, business_unit_id, kind, name)
    VALUES (bu.tenant_id, bu.id, 'room', 'TEST: Paystack check room') RETURNING id INTO v_res;
    INSERT INTO resource_hours (resource_id, business_unit_id, weekday, opens, closes)
    SELECT v_res, bu.id, d, time '08:00', time '20:00' FROM generate_series(1, 7) d;
  END IF;
  INSERT INTO bookable_service (tenant_id, business_unit_id, code, name, description, mode, duration_min, buffer_min,
                                price, deposit_pct, online_bookable, is_active, is_test)
  VALUES (bu.tenant_id, bu.id, 'TEST200', 'TEST: Paystack ₦200 check',
          'Test treatment for checking live Paystack payments (₦200, paid in full online). Switch it off after the test.',
          'service', 15, 0, 200, 100, true, true, true)
  RETURNING id INTO v_svc;
  INSERT INTO service_resource (tenant_id, service_id, resource_id, business_unit_id, role)
  VALUES (bu.tenant_id, v_svc, v_res, bu.id, 'room');
END $$;

SELECT ch.seed_pricelist(id) FROM business_unit WHERE unit_type = 'content_studio';
SELECT ch.seed_spa_test(id) FROM business_unit WHERE unit_type = 'spa';

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ch FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  ch.sum_of(uuid, studio_entry_type), ch.balance_due(uuid), ch.is_system_owner(), ch.refund_cap_pct(uuid),
  ch.add_payment(uuid, payment_method, numeric, text, text),
  ch.create_sale(uuid, uuid, uuid, jsonb, jsonb, jsonb, booking_source, text),
  ch.cancel_sale(uuid, text, boolean),
  ch.request_refund(uuid, numeric, payment_method, text, boolean), ch.decide_refund(uuid, boolean, text),
  ch.start_request(uuid, numeric, text, text, integer), ch.set_request_url(text, text),
  ch.apply_gateway_result(text, text, numeric, text), ch.resolve_payment(text), ch.public_payment(text),
  ch.set_test_outcome(text, text)
TO giddy_app;
