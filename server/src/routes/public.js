import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { parse } from '../lib/validate.js';
import { badRequest, notFound, HttpError } from '../lib/errors.js';
import { withContext } from '../db/context.js';
import { hashToken } from '../auth/tokens.js';
import { config } from '../config.js';
import { gateway, gatewayName } from '../payments/gateway.js';

// ---------------------------------------------------------------------------------------------
// Public booking pages. Nothing here needs a login: each request is resolved to a tenant by its
// public address (or a booking's secret link) and runs as that tenant's "Online booking" system
// account, so the booking engines apply the same rules as for staff.
// ---------------------------------------------------------------------------------------------

const slugParam = z.object({ slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{3,40}$/) });
const unitParams = slugParam.extend({ unitId: z.uuid() });
const tokenParam = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{40,60}$/) });
const guestSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(7).max(30),
  email: z.email().max(200),
});
const roomQuery = z.object({ unitId: z.uuid(), checkIn: z.iso.date(), checkOut: z.iso.date(), adults: z.coerce.number().int().min(1).max(20).default(1) });
const roomBooking = z.object({
  unitId: z.uuid(), roomTypeId: z.uuid(), checkIn: z.iso.date(), checkOut: z.iso.date(),
  adults: z.int().min(1).max(20).default(1), children: z.int().min(0).max(20).default(0),
  notes: z.string().trim().max(1000).nullish(), guest: guestSchema,
});
const slotQuery = z.object({ serviceId: z.uuid(), date: z.iso.date(), slots: z.coerce.number().int().min(1).max(48).optional(), resourceId: z.uuid().optional() });
const studioCheckout = z.object({
  items: z.array(z.object({ serviceId: z.uuid(), resourceId: z.uuid(), startsAt: z.iso.datetime({ offset: true }), slots: z.int().min(1).max(48) })).min(1).max(8),
  guest: guestSchema, notes: z.string().trim().max(1000).nullish(),
});
const appointmentBooking = z.object({
  serviceId: z.uuid(), startsAt: z.iso.datetime({ offset: true }), slots: z.int().min(1).max(48).nullish(),
  notes: z.string().trim().max(1000).nullish(), guest: guestSchema,
});
const verifySchema = z.object({ reference: z.string().trim().min(6).max(100) });
const outcomeSchema = z.object({ outcome: z.enum(['success', 'failed']) });

const ctx = (req, t) => ({ userId: t.agent_id, tenantId: t.tenant_id, correlationId: req.correlationId, ip: req.ip });

async function resolveSlug(req) {
  const { slug } = parse(slugParam, req.params);
  const t = (await withContext({ correlationId: req.correlationId }, (c) => c.query('SELECT * FROM web.resolve($1)', [slug]))).rows[0];
  if (!t?.tenant_id || !t.agent_id) throw notFound('Booking page not found.');
  return t;
}

async function resolveToken(req) {
  const { token } = parse(tokenParam, req.params);
  const t = (await withContext({ correlationId: req.correlationId },
    (c) => c.query('SELECT * FROM web.resolve_booking($1, NULL)', [hashToken(token)]))).rows[0];
  if (!t?.tenant_id) throw notFound('Booking not found. Check the link you were given.');
  return t;
}

const enabled = (c, unitId) => c.query(
  `SELECT bu.id, bu.name, bu.unit_type, bu.time_zone FROM business_unit bu
    WHERE bu.id = $1 AND bu.tenant_id = sec.current_tenant_id() AND bu.is_active
      AND (SELECT value FROM business_unit_setting WHERE business_unit_id = bu.id AND key = 'online.enabled') = 'true'::jsonb`,
  [unitId]).then((r) => {
  if (!r.rows[0]) throw notFound('Online booking is not available for this.');
  return r.rows[0];
});
const setting = async (c, unitId, key, fallback) =>
  (await c.query('SELECT value FROM business_unit_setting WHERE business_unit_id = $1 AND key = $2', [unitId, key])).rows[0]?.value ?? fallback;

const digitsOf = (phone) => phone.replace(/\D/g, '').slice(-10);

/**
 * The customer record for an online guest. A phone number or email belongs to one customer, so a
 * booking joins the record that has it; but details typed on a public page are unverified, so the
 * booking keeps what the guest typed, nothing stored is ever shown back, and a partial match is
 * flagged for the staff to check.
 */
async function findOrCreateCustomer(c, guest) {
  const found = (await c.query(
    `SELECT id, phone_normalized = $1 AND email = $2::citext AND lower(full_name) = lower($3) AS same
       FROM customer WHERE tenant_id = sec.current_tenant_id() AND (phone_normalized = $1 OR email = $2::citext)
      ORDER BY (phone_normalized = $1) DESC LIMIT 1`, [digitsOf(guest.phone), guest.email, guest.fullName])).rows[0];
  if (found) return { customerId: found.id, differ: !found.same };
  const id = (await c.query(
    `INSERT INTO customer (tenant_id, full_name, phone, email) VALUES (sec.current_tenant_id(), $1, $2, $3) RETURNING id`,
    [guest.fullName, guest.phone, guest.email])).rows[0].id;
  return { customerId: id, differ: false };
}

const CHECK_DETAILS = ' The details typed differ from the customer record: check them with the guest.';

/**
 * Limits that stop anyone tying up rooms and appointment times with bookings they never pay for:
 * a guest (by email, phone or network address) may have only a few unpaid online bookings open
 * at once, and a unit only so many unpaid holds in total. Online payment must also be available
 * when a deposit is due, so nothing is held that cannot be paid.
 */
async function checkLimits(c, req, unitId, guest, needsDeposit) {
  if (needsDeposit && gatewayName() === 'none') throw new HttpError(503, 'Online payments are not set up yet. Please call us to book.');
  const perGuest = Number(await setting(c, unitId, 'online.max_open_per_guest', 2));
  const perUnit = Number(await setting(c, unitId, 'online.max_unpaid_holds', 20));
  const open = (await c.query(
    `SELECT count(*) FILTER (WHERE o.guest_email = $2::citext OR o.guest_digits = $3 OR o.client_ip = $4::inet)::int AS mine,
            count(*) FILTER (WHERE o.payment_status = 'pending')::int AS holds
       FROM online_booking o
       LEFT JOIN reservation r ON r.id = o.reservation_id LEFT JOIN appointment a ON a.id = o.appointment_id
      WHERE o.business_unit_id = $1 AND o.payment_status IN ('pending', 'not_needed')
        AND (r.status = 'confirmed' AND r.check_out >= current_date OR a.status = 'booked' AND a.ends_at > now())`,
    [unitId, guest.email, digitsOf(guest.phone), req.ip ?? null])).rows[0];
  if (open.mine >= perGuest) {
    throw new HttpError(429, 'You already have unpaid online bookings with us. Pay for or cancel one first, or call us.');
  }
  if (needsDeposit && open.holds >= perUnit) {
    throw new HttpError(503, 'Online booking is very busy right now. Please try again in a few minutes or call us.');
  }
}

/** Creates the online booking record; returns the guest's secret link token. */
async function recordBooking(c, req, { unitId, reservationId, appointmentId, customerId, differ, guest, amount, holdMinutes }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const id = (await c.query(
    `INSERT INTO online_booking (tenant_id, business_unit_id, reservation_id, appointment_id, customer_id, manage_token_hash,
                                 amount_due, payment_status, guest_name, guest_email, guest_phone, guest_digits, client_ip, details_differ)
     VALUES (sec.current_tenant_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::inet, $13) RETURNING id`,
    [unitId, reservationId ?? null, appointmentId ?? null, customerId, hashToken(token), amount, amount > 0 ? 'pending' : 'not_needed',
      guest.fullName, guest.email, guest.phone, digitsOf(guest.phone), req.ip ?? null, differ])).rows[0].id;
  if (amount > 0) await c.query('SELECT web.set_hold($1, $2)', [id, holdMinutes]);
  return { id, token };
}

/**
 * Sends the guest to pay a pending booking. A payment page already opened for it with the same
 * gateway is reused, so a guest who clicks "Pay" twice still has one payment to make; every
 * reference ever started stays linked to the booking, so whichever one is paid is applied.
 */
async function startPayment(req, t, bookingId, token) {
  const name = gatewayName();
  const b = await withContext(ctx(req, t), async (c) => {
    const o = (await c.query('SELECT amount_due, guest_email FROM online_booking WHERE id = $1 FOR UPDATE', [bookingId])).rows[0];
    const open = (await c.query(
      `SELECT reference, payment_url FROM online_payment_attempt WHERE online_booking_id = $1 AND gateway = $2 AND payment_url IS NOT NULL
        ORDER BY created_at DESC LIMIT 1`, [bookingId, name])).rows[0];
    if (open) return { ...o, url: open.payment_url };
    const reference = `GDY-${crypto.randomBytes(9).toString('base64url')}`;
    await c.query(`INSERT INTO online_payment_attempt (reference, tenant_id, online_booking_id, gateway) VALUES ($1, sec.current_tenant_id(), $2, $3)`,
      [reference, bookingId, name]);
    await c.query('UPDATE online_booking SET payment_reference = $2, gateway = $3, gateway_data = gateway_data || $4 WHERE id = $1',
      [bookingId, reference, name, JSON.stringify({
        started_at: new Date().toISOString(),
        // Only the test gateway needs to know where to send the guest back (Paystack is told via callback_url).
        ...(name === 'test' ? { return_url: `/book/manage/${token}` } : {}),
      })]);
    return { ...o, reference };
  });
  if (b.url) return b.url;
  const { url } = await gateway().initialize({
    email: b.guest_email, amount: Number(b.amount_due), reference: b.reference, callbackUrl: `${config.publicUrl}/book/manage/${token}`,
    metadata: { booking_id: bookingId },
  });
  await withContext(ctx(req, t), (c) => c.query('UPDATE online_payment_attempt SET payment_url = $2 WHERE reference = $1', [b.reference, url]));
  return url;
}

/** Is this payment reference one started for this booking? */
const attemptOf = async (c, bookingId, reference) =>
  (await c.query('SELECT 1 FROM online_payment_attempt WHERE online_booking_id = $1 AND reference = $2', [bookingId, reference])).rows.length > 0;

/**
 * Applies a successful payment to the booking (idempotent): posts it to the guest bill or folio,
 * releases the hold and tells the unit's staff. A payment that arrives after the hold was released
 * is kept on record and flagged for a refund.
 */
async function confirmPayment(c, bookingId, reference, result) {
  await sweep(c);
  const o = (await c.query('SELECT * FROM online_booking WHERE id = $1 FOR UPDATE', [bookingId])).rows[0];
  if (!o || o.payment_status === 'not_needed') return o;
  if (o.payment_status === 'paid') {
    // A second payment for the same booking (two payment pages paid): keep it on record for a refund.
    const seen = [o.gateway_data?.paid_reference, ...(o.gateway_data?.extra_payments ?? [])];
    if (result.status === 'success' && !seen.includes(reference)) {
      await c.query(`UPDATE online_booking SET gateway_data = jsonb_set(gateway_data, '{extra_payments}', coalesce(gateway_data -> 'extra_payments', '[]') || to_jsonb($2::text)) WHERE id = $1`,
        [o.id, reference]);
      await c.query('SELECT web.notify($1, $2, $3, $4)', [o.business_unit_id, 'Duplicate online payment: refund due',
        `Reference ${reference} paid a booking that was already paid (${o.gateway_data?.paid_reference}). Refund it from the Paystack dashboard.`, null]);
    }
    return o;
  }
  if (result.status !== 'success') {
    await c.query(`UPDATE online_booking SET gateway_data = gateway_data || $2 WHERE id = $1`,
      [o.id, JSON.stringify({ last_status: result.status, checked_at: new Date().toISOString() })]);
    return o;
  }
  if (Math.round(Number(result.amount) * 100) !== Math.round(Number(o.amount_due) * 100) || (result.currency && result.currency !== o.currency)) {
    await c.query(`UPDATE online_booking SET gateway_data = gateway_data || $2 WHERE id = $1`,
      [o.id, JSON.stringify({ mismatch: { amount: result.amount, currency: result.currency } })]);
    await c.query('SELECT web.notify($1, $2, $3, $4)', [o.business_unit_id, 'Online payment needs checking',
      `Reference ${reference}: the amount paid does not match the deposit due.`, null]);
    return o;
  }
  await c.query('SELECT web.lock_checkout_appointments($1)', [o.id]);
  const items = (await c.query(
    `SELECT a.id, a.status, a.hold_expires_at, i.amount_due,
            bk.expected_total(a.id) - bk.bill_paid(b.id) AS balance_due
       FROM online_booking_item i JOIN appointment a ON a.id = i.appointment_id
       JOIN appointment_bill b ON b.appointment_id = a.id
      WHERE i.online_booking_id = $1 ORDER BY a.id`, [o.id])).rows;
  const live = o.reservation_id
    ? (await c.query(`SELECT r.status = 'confirmed' AS live, r.booking_ref, f.id AS folio_id FROM reservation r JOIN folio f ON f.reservation_id = r.id WHERE r.id = $1`, [o.reservation_id])).rows[0]
    : (await c.query(`SELECT a.status = 'booked' AS live, a.booking_ref FROM appointment a WHERE a.id = $1`, [o.appointment_id])).rows[0];
  if (!live.live || (items.length && (o.payment_status === 'expired' || items.some((i) => i.status !== 'booked'
    || new Date(i.hold_expires_at) < new Date() || Number(i.balance_due) < Number(i.amount_due))))) {
    await c.query(`UPDATE online_booking SET payment_status = 'paid', paid_at = now(),
                     gateway_data = gateway_data || jsonb_build_object('late', true, 'paid_reference', $2::text) WHERE id = $1`, [o.id, reference]);
    await c.query('SELECT web.notify($1, $2, $3, $4)', [o.business_unit_id, 'Late online payment: refund due',
      `${live.booking_ref} was released before the payment (${reference}) arrived. Refund it from the Paystack dashboard or rebook the guest.`, null]);
    return o;
  }
  if (o.reservation_id) {
    await c.query(`SELECT apt.folio_post($1, 'payment', 'Online payment (Paystack)', $2, 'card', $3)`, [live.folio_id, o.amount_due, reference]);
  } else if (items.length) {
    for (const item of items) {
      if (Number(item.amount_due) > 0) await c.query(`SELECT bk.bill_post($1, 'payment', 'Online studio payment (Paystack)', $2, 'card', $3)`,
        [item.id, item.amount_due, reference]);
    }
  } else {
    await c.query(`SELECT bk.bill_post($1, 'payment', 'Online deposit (Paystack)', $2, 'card', $3)`, [o.appointment_id, o.amount_due, reference]);
  }
  await c.query('SELECT web.set_hold($1, NULL)', [o.id]);
  await c.query(`UPDATE online_booking SET payment_status = 'paid', paid_at = now(), payment_reference = $2,
                   gateway_data = gateway_data || jsonb_build_object('paid_reference', $2::text) WHERE id = $1`, [o.id, reference]);
  await c.query('SELECT web.notify($1, $2, $3, $4)', [o.business_unit_id, 'New online booking',
    `${live.booking_ref}: deposit paid online.${o.details_differ ? CHECK_DETAILS : ''}`, o.reservation_id ? `/front-desk/${o.business_unit_id}/reservations/${o.reservation_id}`
      : `/appointments/${o.business_unit_id}/${o.appointment_id}`]);
  return o;
}

/** Online bookings may be made only so far ahead (online.max_days_ahead). */
async function checkAhead(c, unitId, startsAt) {
  const days = Number(await setting(c, unitId, 'online.max_days_ahead', 365));
  if (new Date(startsAt) - Date.now() > (days + 1) * 86_400_000) {
    throw badRequest(`Online bookings can be made up to ${days} days ahead. Please call us for later dates.`);
  }
}

const sweep = (c) => c.query('SELECT web.expire_holds()');

/** Releases unpaid holds for every tenant that has some (run on a timer). */
export async function sweepHolds() {
  const tenants = (await withContext({}, (c) => c.query('SELECT * FROM web.tenants_with_holds()'))).rows;
  for (const t of tenants) {
    await withContext({ userId: t.agent_id, tenantId: t.tenant_id }, sweep).catch((err) => console.error('hold sweep', err.message));
  }
}

export function publicRoutes() {
  const router = Router();
  const writes = rateLimit({ windowMs: 60_000, limit: config.isTest ? 100_000 : 20, standardHeaders: 'draft-8', legacyHeaders: false });

  // ---------------- payment gateway callbacks ----------------
  router.post('/paystack/webhook', async (req, res) => {
    let g;
    try { g = gateway(); } catch { return res.status(503).end(); }
    if (g.name !== 'paystack' || !g.verifySignature(req.rawBody, req.get('x-paystack-signature'))) return res.status(401).end();
    const event = req.body;
    if (event?.event === 'charge.success' && event.data?.reference) {
      const t = (await withContext({}, (c) => c.query('SELECT * FROM web.resolve_booking(NULL, $1)', [event.data.reference]))).rows[0];
      if (t?.tenant_id) {
        await withContext(ctx(req, t), (c) => confirmPayment(c, t.booking_id, event.data.reference,
          { status: event.data.status, amount: event.data.amount / 100, currency: event.data.currency }));
      }
    }
    res.status(200).end();
  });

  // The test gateway's "payment page" (development only).
  router.get('/test-payments/:reference', async (req, res) => {
    const { reference } = parse(verifySchema, req.params);
    if (gatewayName() !== 'test') throw notFound();
    const t = (await withContext({}, (c) => c.query('SELECT * FROM web.resolve_booking(NULL, $1)', [reference]))).rows[0];
    if (!t?.tenant_id) throw notFound('Payment not found.');
    const row = await withContext(ctx(req, t), async (c) => (await c.query(
      `SELECT o.amount_due, o.currency, o.payment_status, bu.name AS unit_name, o.gateway_data ->> 'return_url' AS return_url,
              coalesce((SELECT booking_ref FROM reservation WHERE id = o.reservation_id), (SELECT booking_ref FROM appointment WHERE id = o.appointment_id)) AS booking_ref
         FROM online_booking o JOIN business_unit bu ON bu.id = o.business_unit_id WHERE o.id = $1`, [t.booking_id])).rows[0]);
    res.json(row);
  });
  router.post('/test-payments/:reference', writes, async (req, res) => {
    const { reference } = parse(verifySchema, req.params);
    const { outcome } = parse(outcomeSchema, req.body);
    if (gatewayName() !== 'test') throw notFound();
    const t = (await withContext({}, (c) => c.query('SELECT * FROM web.resolve_booking(NULL, $1)', [reference]))).rows[0];
    if (!t?.tenant_id) throw notFound('Payment not found.');
    await withContext(ctx(req, t), async (c) => {
      if (!(await attemptOf(c, t.booking_id, reference))) throw notFound('Payment not found.');
      await c.query(`UPDATE online_booking SET gateway_data = jsonb_set(gateway_data, '{test_outcomes}',
                       coalesce(gateway_data -> 'test_outcomes', '{}') || jsonb_build_object($3::text, $2::text)) WHERE id = $1`,
        [t.booking_id, outcome, reference]);
    });
    res.status(204).end();
  });

  // ---------------- a guest's own booking (by secret link) ----------------
  const summary = async (c, bookingId) => {
    const o = (await c.query(
      `SELECT o.id, o.amount_due, o.currency, o.payment_status, o.paid_at, o.cancel_requested_at, o.payment_reference, o.gateway_data,
              bu.name AS unit_name, bu.unit_type, bu.time_zone, o.guest_name,
              r.booking_ref AS res_ref, r.status AS res_status, r.check_in, r.check_out, r.hold_expires_at AS res_hold,
              (SELECT string_agg(t.name, ', ') FROM reservation_room rr JOIN room_type t ON t.id = rr.room_type_id WHERE rr.reservation_id = r.id) AS room_types,
              a.booking_ref AS appt_ref, a.status AS appt_status, a.starts_at, a.ends_at, a.hold_expires_at AS appt_hold, s.name AS service_name,
              (SELECT value FROM business_unit_setting WHERE business_unit_id = bu.id AND key = 'online.cancel_hours') AS cancel_hours,
              extract(epoch FROM coalesce(a.starts_at, (r.check_in + time '14:00') AT TIME ZONE bu.time_zone) - now()) / 3600 AS hours_left,
              to_char(r.check_in, 'YYYY-MM-DD') AS check_in_text, to_char(r.check_out, 'YYYY-MM-DD') AS check_out_text
         FROM online_booking o JOIN business_unit bu ON bu.id = o.business_unit_id
         LEFT JOIN reservation r ON r.id = o.reservation_id
         LEFT JOIN appointment a ON a.id = o.appointment_id LEFT JOIN bookable_service s ON s.id = a.service_id
        WHERE o.id = $1`, [bookingId])).rows[0];
    const items = (await c.query(
      `SELECT a.booking_ref, a.status, a.starts_at, a.ends_at, s.name AS service_name, i.amount_due,
              (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM appointment_resource ar
                 JOIN bookable_resource r ON r.id = ar.resource_id WHERE ar.appointment_id = a.id AND r.kind = 'booth') AS booth_name
         FROM online_booking_item i JOIN appointment a ON a.id = i.appointment_id
         JOIN bookable_service s ON s.id = a.service_id WHERE i.online_booking_id = $1 ORDER BY a.starts_at, a.booking_ref`, [bookingId])).rows;
    const kind = items.length ? 'studio_cart' : o.res_ref ? 'stay' : 'appointment';
    const status = items.length ? (items.every((i) => i.status === 'cancelled') ? 'cancelled'
      : items.some((i) => ['booked', 'checked_in'].includes(i.status)) ? 'booked' : o.appt_status) : o.res_status ?? o.appt_status;
    const active = ['confirmed', 'booked'].includes(status);
    const hoursLeft = items.length ? Math.min(...items.map((i) => (new Date(i.starts_at) - Date.now()) / 3600_000)) : Number(o.hours_left);
    const paidSomething = o.payment_status === 'paid';
    return {
      kind, unitName: o.unit_name, unitType: o.unit_type, timeZone: o.time_zone, guestName: o.guest_name,
      bookingRef: o.res_ref ?? o.appt_ref, status, roomTypes: o.room_types, checkIn: o.check_in_text, checkOut: o.check_out_text,
      serviceName: o.service_name, startsAt: o.starts_at, endsAt: o.ends_at,
      ...(items.length ? { items: items.map((i) => ({ bookingRef: i.booking_ref, status: i.status, startsAt: i.starts_at,
        endsAt: i.ends_at, serviceName: i.service_name, boothName: i.booth_name, amount: Number(i.amount_due) })) } : {}),
      amountDue: Number(o.amount_due), currency: o.currency, paymentStatus: o.payment_status, paidAt: o.paid_at,
      paymentNeedsReview: Boolean(o.gateway_data?.late),
      holdExpiresAt: o.res_hold ?? o.appt_hold, cancelRequestedAt: o.cancel_requested_at, cancelHours: Number(o.cancel_hours ?? 24),
      canPay: active && o.payment_status === 'pending' && (!items.length || items.every((i) => i.status === 'booked')),
      canCancel: active && !paidSomething && (o.payment_status === 'pending' || hoursLeft >= Number(o.cancel_hours ?? 24)),
      canRequestCancel: active && paidSomething && !o.cancel_requested_at,
    };
  };

  router.get('/manage/:token', async (req, res) => {
    const t = await resolveToken(req);
    res.json(await withContext(ctx(req, t), async (c) => { await sweep(c); return summary(c, t.booking_id); }));
  });

  router.post('/manage/:token/verify', writes, async (req, res) => {
    const t = await resolveToken(req);
    const { reference } = parse(verifySchema, req.body);
    const row = await withContext(ctx(req, t), async (c) => {
      if (!(await attemptOf(c, t.booking_id, reference))) throw badRequest('That payment does not belong to this booking.');
      return (await c.query('SELECT * FROM online_booking WHERE id = $1', [t.booking_id])).rows[0];
    });
    // Checked while pending, and after payment too (a second payment page may also have been paid).
    if (['pending', 'paid', 'expired'].includes(row.payment_status) && row.gateway_data?.paid_reference !== reference) {
      const result = await gateway().verify(reference, row);
      await withContext(ctx(req, t), (c) => confirmPayment(c, t.booking_id, reference, result));
    }
    res.json(await withContext(ctx(req, t), (c) => summary(c, t.booking_id)));
  });

  router.post('/manage/:token/pay', writes, async (req, res) => {
    const t = await resolveToken(req);
    const { token } = req.params;
    const s = await withContext(ctx(req, t), async (c) => { await sweep(c); return summary(c, t.booking_id); });
    if (!s.canPay) throw badRequest('This booking has nothing to pay online.');
    res.json({ paymentUrl: await startPayment(req, t, t.booking_id, token) });
  });

  router.post('/manage/:token/cancel', writes, async (req, res) => {
    const t = await resolveToken(req);
    const result = await withContext(ctx(req, t), async (c) => {
      const o = (await c.query('SELECT * FROM online_booking WHERE id = $1 FOR UPDATE', [t.booking_id])).rows[0];
      const s = await summary(c, t.booking_id);
      if (s.canCancel) {
        if (o.reservation_id) await c.query(`SELECT apt.cancel($1, 'cancelled', 'Cancelled online by the guest')`, [o.reservation_id]);
        else {
          const ids = (await c.query(`SELECT id FROM appointment WHERE status = 'booked' AND (id = $1 OR id IN
            (SELECT appointment_id FROM online_booking_item WHERE online_booking_id = $2)) ORDER BY id`, [o.appointment_id, o.id])).rows;
          for (const a of ids) await c.query(`SELECT bk.cancel($1, 'cancelled', 'Cancelled online by the guest', false)`, [a.id]);
        }
        if (o.payment_status === 'pending') await c.query(`UPDATE online_booking SET payment_status = 'expired' WHERE id = $1`, [o.id]);
        await c.query('SELECT web.notify($1, $2, $3, $4)', [o.business_unit_id, 'Online booking cancelled by the guest', s.bookingRef, null]);
        return 'cancelled';
      }
      if (s.canRequestCancel) {
        await c.query('UPDATE online_booking SET cancel_requested_at = now() WHERE id = $1', [o.id]);
        await c.query('SELECT web.notify($1, $2, $3, $4)', [o.business_unit_id, 'Guest asks to cancel a paid online booking',
          `${s.bookingRef}: decide on the refund and cancel it.`, o.reservation_id ? `/front-desk/${o.business_unit_id}/reservations/${o.reservation_id}`
            : `/appointments/${o.business_unit_id}/${o.appointment_id}`]);
        return 'requested';
      }
      throw badRequest(s.status && !['confirmed', 'booked'].includes(s.status) ? 'This booking is no longer active.'
        : `Online cancellation closes ${s.cancelHours} hours before the start. Please call us.`);
    });
    res.json({ result, booking: await withContext(ctx(req, t), (c) => summary(c, t.booking_id)) });
  });

  // ---------------- a tenant's public booking page ----------------
  router.get('/:slug', async (req, res) => {
    const t = await resolveSlug(req);
    const units = await withContext(ctx(req, t), async (c) => (await c.query(
      `SELECT bu.id, bu.code, bu.name, bu.unit_type FROM business_unit bu
        WHERE bu.tenant_id = sec.current_tenant_id() AND bu.is_active
          AND (SELECT value FROM business_unit_setting WHERE business_unit_id = bu.id AND key = 'online.enabled') = 'true'::jsonb
        ORDER BY CASE bu.unit_type WHEN 'apartments' THEN 1 WHEN 'spa' THEN 2 ELSE 3 END`)).rows);
    res.json({ name: t.tenant_name, gateway: gatewayName(), units });
  });

  router.get('/:slug/rooms', async (req, res) => {
    const t = await resolveSlug(req);
    const q = parse(roomQuery, req.query);
    if (q.checkOut <= q.checkIn) throw badRequest('Check-out must be after check-in.');
    const rows = await withContext(ctx(req, t), async (c) => {
      const unit = await enabled(c, q.unitId);
      if (unit.unit_type !== 'apartments') throw notFound('Online booking is not available for this.');
      await sweep(c);
      const pct = Number(await setting(c, unit.id, 'online.deposit_pct', 100));
      return (await c.query(
        `SELECT t.id AS room_type_id, t.name, t.description, t.max_adults, t.max_children, t.amenities, x.nights, x.stay_net,
                bk.gross($1, x.stay_net) AS stay_total, round(bk.gross($1, x.stay_net) * $5 / 100, 2) AS deposit,
                (SELECT count(*) FROM room r WHERE r.room_type_id = t.id AND r.is_active AND r.status <> 'out_of_order'
                    AND NOT EXISTS (SELECT 1 FROM room_night n WHERE n.room_id = r.id AND n.stay_date >= $2 AND n.stay_date < $3))::int AS free
           FROM room_type t
           CROSS JOIN LATERAL (SELECT count(*)::int AS nights, sum(apt.nightly_rate(t.id, d::date)) AS stay_net
                                 FROM generate_series($2::date, $3::date - 1, interval '1 day') d) x
          WHERE t.business_unit_id = $1 AND t.is_active AND t.max_adults >= $4
          ORDER BY x.stay_net`, [unit.id, q.checkIn, q.checkOut, q.adults, pct])).rows;
    });
    res.json(rows.filter((r) => r.free > 0).map(({ free, ...r }) => ({ ...r, available: true })));
  });

  router.post('/:slug/rooms', writes, async (req, res) => {
    const t = await resolveSlug(req);
    const b = parse(roomBooking, req.body);
    const made = await withContext(ctx(req, t), async (c) => {
      const unit = await enabled(c, b.unitId);
      if (unit.unit_type !== 'apartments') throw notFound('Online booking is not available for this.');
      await sweep(c);
      const nights = Math.round((new Date(b.checkOut) - new Date(b.checkIn)) / 86_400_000);
      const maxNights = Number(await setting(c, unit.id, 'online.max_nights', 30));
      if (nights > maxNights) throw badRequest(`Stays of more than ${maxNights} nights cannot be booked online. Please call us.`);
      await checkAhead(c, unit.id, `${b.checkIn}T12:00:00Z`);
      const pct = Number(await setting(c, unit.id, 'online.deposit_pct', 100));
      await checkLimits(c, req, unit.id, b.guest, pct > 0);
      const { customerId, differ } = await findOrCreateCustomer(c, b.guest);
      const resId = (await c.query(`SELECT apt.book($1, $2, 'online', $3, $4, $5, $6, $7, $8) AS id`,
        [unit.id, customerId, b.checkIn, b.checkOut, b.adults, b.children, b.notes ?? null, JSON.stringify([{ roomTypeId: b.roomTypeId }])])).rows[0].id;
      const amount = Number((await c.query(
        `SELECT round(bk.gross($2, sum(n.rate)) * $3 / 100, 2) AS a FROM room_night n JOIN reservation_room rr ON rr.id = n.reservation_room_id
          WHERE rr.reservation_id = $1`, [resId, unit.id, pct])).rows[0].a);
      const hold = Number(await setting(c, unit.id, 'online.hold_minutes', 15));
      const rec = await recordBooking(c, req, { unitId: unit.id, reservationId: resId, customerId, differ, guest: b.guest, amount, holdMinutes: hold });
      const ref = (await c.query('SELECT booking_ref FROM reservation WHERE id = $1', [resId])).rows[0].booking_ref;
      if (amount === 0) {
        await c.query('SELECT web.notify($1, $2, $3, $4)', [unit.id, 'New online booking', `${ref}: no deposit needed.${differ ? CHECK_DETAILS : ''}`, `/front-desk/${unit.id}/reservations/${resId}`]);
      }
      return { ...rec, amount, bookingRef: ref };
    });
    const paymentUrl = made.amount > 0 ? await startPayment(req, t, made.id, made.token) : null;
    res.status(201).json({ token: made.token, bookingRef: made.bookingRef, amount: made.amount, paymentUrl });
  });

  router.get('/:slug/units/:unitId/services', async (req, res) => {
    const t = await resolveSlug(req);
    const { unitId } = parse(unitParams, req.params);
    res.json(await withContext(ctx(req, t), async (c) => {
      const unit = await enabled(c, unitId);
      const services = (await c.query(
        `SELECT s.id, s.name, s.description, s.mode, s.duration_min, s.min_slots, s.max_slots, s.price, s.deposit_pct
           FROM bookable_service s WHERE s.business_unit_id = $1 AND s.is_active AND s.online_bookable
            AND EXISTS (SELECT 1 FROM service_resource sr WHERE sr.service_id = s.id) ORDER BY s.name`, [unit.id])).rows;
      if (unit.unit_type === 'content_studio') {
        const booths = (await c.query(`SELECT sr.service_id, r.id, r.name, sr.role FROM service_resource sr
          JOIN bookable_resource r ON r.id = sr.resource_id JOIN bookable_service s ON s.id = sr.service_id
          WHERE r.business_unit_id = $1 AND r.kind = 'booth' AND r.is_active AND s.is_active AND s.online_bookable
          ORDER BY r.name`, [unit.id])).rows;
        for (const s of services) s.booths = booths.filter((b) => b.service_id === s.id).map((b) => ({ id: b.id, name: b.name }));
      }
      return { unit: { id: unit.id, name: unit.name, unitType: unit.unit_type, timeZone: unit.time_zone }, services };
    }));
  });

  router.get('/:slug/units/:unitId/availability', async (req, res) => {
    const t = await resolveSlug(req);
    const { unitId } = parse(unitParams, req.params);
    const q = parse(slotQuery, req.query);
    res.json(await withContext(ctx(req, t), async (c) => {
      const unit = await enabled(c, unitId);
      const ok = (await c.query('SELECT 1 FROM bookable_service WHERE id = $1 AND business_unit_id = $2 AND online_bookable AND is_active', [q.serviceId, unitId])).rows[0];
      if (!ok) throw notFound('That service cannot be booked online.');
      await sweep(c);
      const preferred = q.resourceId ? await boothPreference(c, unit, q.serviceId, q.resourceId) : {};
      const rows = (await c.query(`SELECT starts_at, ends_at FROM bk.availability($1, $2, $3, $4)`,
        [q.serviceId, q.date, q.slots ?? null, JSON.stringify(preferred)])).rows;
      if (q.resourceId) {
        const total = Number((await c.query(`SELECT bk.gross(business_unit_id, price * $2) AS total FROM bookable_service WHERE id = $1`, [q.serviceId, q.slots ?? 1])).rows[0].total);
        for (const row of rows) row.total = total;
      }
      return rows;
    }));
  });

  router.post('/:slug/units/:unitId/appointments', writes, async (req, res) => {
    const t = await resolveSlug(req);
    const { unitId } = parse(unitParams, req.params);
    const b = parse(appointmentBooking, req.body);
    const made = await withContext(ctx(req, t), async (c) => {
      const unit = await enabled(c, unitId);
      const ok = (await c.query('SELECT 1 FROM bookable_service WHERE id = $1 AND business_unit_id = $2 AND online_bookable AND is_active', [b.serviceId, unit.id])).rows[0];
      if (!ok) throw notFound('That service cannot be booked online.');
      await sweep(c);
      await checkAhead(c, unit.id, b.startsAt);
      const needsDeposit = (await c.query('SELECT deposit_pct > 0 AS d FROM bookable_service WHERE id = $1', [b.serviceId])).rows[0].d;
      await checkLimits(c, req, unit.id, b.guest, needsDeposit);
      const { customerId, differ } = await findOrCreateCustomer(c, b.guest);
      const apptId = (await c.query(`SELECT bk.book($1, $2, $3, $4, 'online', $5, '{}') AS id`,
        [b.serviceId, customerId, b.startsAt, b.slots ?? null, b.notes ?? null])).rows[0].id;
      const a = (await c.query('SELECT booking_ref, deposit_due FROM appointment WHERE id = $1', [apptId])).rows[0];
      const amount = Number(a.deposit_due);
      const hold = Number(await setting(c, unit.id, 'online.hold_minutes', 15));
      const rec = await recordBooking(c, req, { unitId: unit.id, appointmentId: apptId, customerId, differ, guest: b.guest, amount, holdMinutes: hold });
      if (amount === 0) {
        await c.query('SELECT web.notify($1, $2, $3, $4)', [unit.id, 'New online booking', `${a.booking_ref}: no deposit needed.${differ ? CHECK_DETAILS : ''}`, `/appointments/${unit.id}/${apptId}`]);
      }
      return { ...rec, amount, bookingRef: a.booking_ref };
    });
    const paymentUrl = made.amount > 0 ? await startPayment(req, t, made.id, made.token) : null;
    res.status(201).json({ token: made.token, bookingRef: made.bookingRef, amount: made.amount, paymentUrl });
  });

  router.post('/:slug/units/:unitId/studio-checkout', writes, async (req, res) => {
    const t = await resolveSlug(req);
    const { unitId } = parse(unitParams, req.params);
    const b = parse(studioCheckout, req.body);
    const made = await withContext(ctx(req, t), async (c) => {
      const unit = await enabled(c, unitId);
      if (unit.unit_type !== 'content_studio') throw badRequest('This checkout is for studio booths only.');
      await sweep(c);
      // Serialize this unit's cart creation and lock all candidate resources in one order,
      // including candidates for other roles. Opposite cart orders cannot deadlock.
      const selections = [];
      for (const item of b.items) {
        const preferred = await boothPreference(c, unit, item.serviceId, item.resourceId);
        await checkAhead(c, unit.id, item.startsAt);
        selections.push({ ...item, preferred });
      }
      await c.query('SELECT web.lock_studio_resources($1, $2)', [unit.id, b.items.map((i) => i.serviceId)]);
      // Count this as one checkout, with at most eight appointments. Existing guest/unit
      // checkout limits still apply, including free bookings.
      await checkLimits(c, req, unit.id, b.guest, false);
      const { customerId, differ } = await findOrCreateCustomer(c, b.guest);
      const appointments = [];
      for (const item of selections) {
        const id = (await c.query(`SELECT bk.book($1, $2, $3, $4, 'online', $5, $6) AS id`,
          [item.serviceId, customerId, item.startsAt, item.slots, b.notes ?? null, JSON.stringify(item.preferred)])).rows[0].id;
        appointments.push((await c.query(`SELECT id, booking_ref, bk.gross(business_unit_id, price) AS amount FROM appointment WHERE id = $1`, [id])).rows[0]);
      }
      const amount = appointments.reduce((sum, a) => sum + Math.round(Number(a.amount) * 100), 0) / 100;
      if (amount > 0) await checkLimits(c, req, unit.id, b.guest, true);
      const hold = Number(await setting(c, unit.id, 'online.hold_minutes', 15));
      const rec = await recordBooking(c, req, { unitId: unit.id, appointmentId: appointments[0].id, customerId, differ, guest: b.guest, amount, holdMinutes: hold });
      for (const a of appointments) await c.query(`INSERT INTO online_booking_item
        (tenant_id, business_unit_id, online_booking_id, appointment_id, amount_due)
        VALUES (sec.current_tenant_id(), $1, $2, $3, $4)`, [unit.id, rec.id, a.id, a.amount]);
      await c.query('SELECT web.set_hold($1, $2)', [rec.id, amount > 0 ? hold : null]);
      if (amount === 0) await c.query('SELECT web.notify($1, $2, $3, $4)',
        [unit.id, 'New online booking', `${appointments.map((a) => a.booking_ref).join(', ')}: no payment needed.${differ ? CHECK_DETAILS : ''}`, `/appointments/${unit.id}/${appointments[0].id}`]);
      return { ...rec, amount, bookingRef: appointments[0].booking_ref };
    });
    // The appointments are committed before contacting the provider. If it is
    // temporarily down, keep the guest's private link so they can retry payment
    // on the existing checkout instead of creating duplicate bookings.
    let paymentUrl = null;
    if (made.amount > 0) {
      try { paymentUrl = await startPayment(req, t, made.id, made.token); }
      catch { /* The manage page offers Pay again while the holds remain live. */ }
    }
    res.status(201).json({ token: made.token, bookingRef: made.bookingRef, amount: made.amount, paymentUrl });
  });

  return router;
}

// The public selector may choose a booth, never staff or a resource from another
// service/unit. Its configured role is used instead of assuming the role's name.
async function boothPreference(c, unit, serviceId, resourceId) {
  if (unit.unit_type !== 'content_studio') throw badRequest('Booth selection is available for the studio only.');
  const row = (await c.query(`SELECT sr.role FROM service_resource sr
    JOIN bookable_resource r ON r.id = sr.resource_id JOIN bookable_service s ON s.id = sr.service_id
    WHERE sr.service_id = $1 AND r.id = $2 AND r.business_unit_id = $3 AND r.kind = 'booth' AND r.is_active
      AND s.mode = 'slot' AND s.is_active AND s.online_bookable`, [serviceId, resourceId, unit.id])).rows[0];
  if (!row) throw notFound('That booth cannot be booked for this service.');
  return { [row.role]: resourceId };
}
