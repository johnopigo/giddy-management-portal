import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../lib/validate.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { config } from '../config.js';
import { gateway, gatewayName } from '../payments/gateway.js';
import { sweepQuietly } from '../services/studioOnline.js';
import { CHAT_SOURCES, waDigits } from './chatPublic.js';

// ---------------------------------------------------------------------------------------------
// ORÄ Content Haus sales: the pricelist (managers), the point of sale (desk), refunds with
// approval, Paystack link/QR payments, receipts and the daily sales report. Every rule about
// money and bookings is enforced in the database (ch.* and bk.* functions, row-level security).
// ---------------------------------------------------------------------------------------------

const unitParam = z.object({ businessUnitId: z.uuid() });
const idParams = unitParam.extend({ id: z.uuid() });
const refParams = idParams.extend({ reference: z.string().regex(/^POS-[A-Za-z0-9_-]{8,40}$/) });
const dateQuery = z.object({ date: z.iso.date() });
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,20}$/, 'codes are 2–20 letters, digits, - or _');
const money = z.number().nonnegative().max(1e9);
const name = z.string().trim().min(2).max(80);
const description = z.string().trim().max(500);

const backgroundSchema = z.object({
  code, name, description: description.default(''), price: money,
  minHours: z.int().min(1).max(24).default(1), maxHours: z.int().min(1).max(24).default(12),
});
const backgroundPatch = z.object({
  name: name.optional(), description: description.optional(), price: money.optional(),
  minHours: z.int().min(1).max(24).optional(), maxHours: z.int().min(1).max(24).optional(),
  isActive: z.boolean().optional(), onlineBookable: z.boolean().optional(), confirm: z.boolean().optional(),
  photoUrl: z.string().trim().max(500).regex(/^(\/[A-Za-z0-9_./-]+|https:\/\/[^\s"'<>]+)$/, 'a photo address starts with / or https://').nullish(),
  accent: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/, 'a colour looks like #9a3f2f').nullish(),
});
const extraSchema = z.object({ code, name, description: description.default(''), perHour: z.boolean().default(false), price: money });
const extraPatch = z.object({
  name: name.optional(), description: description.optional(), perHour: z.boolean().optional(), price: money.optional(),
  isActive: z.boolean().optional(), confirm: z.boolean().optional(),
});
const packageSchema = z.object({
  code, name, description: description.default(''), minBackgrounds: z.int().min(2).max(20).default(2),
  discountPct: z.number().min(0).max(100),
});
const packagePatch = z.object({
  name: name.optional(), description: description.optional(), minBackgrounds: z.int().min(2).max(20).optional(),
  discountPct: z.number().min(0).max(100).optional(), isActive: z.boolean().optional(),
});
const settingsSchema = z.object({
  vatPct: z.number().min(0).max(50).optional(),
  receiptFooter: z.string().trim().max(400).optional(),
  promoUntil: z.iso.date().nullable().optional(),
  promoLabel: z.string().trim().max(80).optional(),
  depositPct: z.number().min(0).max(100).optional(),
  // The studio's WhatsApp number for the chat page: + and the country code, or blank to hide the button.
  chatWhatsapp: z.string().trim().max(30)
    .refine((v) => v === '' || waDigits(v) !== null, 'type the full WhatsApp number, like +2349100064877').optional(),
});
const tapQuery = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) });
const method = z.enum(['cash', 'card', 'transfer']);
const paymentSchema = z.object({
  method, amount: z.number().positive().max(1e10),
  reference: z.string().trim().max(80).nullish(),
  channel: z.enum(['desk', 'bank_pos']).optional(),
});
const saleSchema = z.object({
  customerId: z.uuid(),
  packageId: z.uuid().nullish(),
  source: z.enum(['walk_in', 'phone', 'direct']).default('walk_in'),
  notes: z.string().trim().max(1000).nullish(),
  backgrounds: z.array(z.object({
    serviceId: z.uuid(), startsAt: z.iso.datetime({ offset: true }), hours: z.int().min(1).max(24),
  })).max(20).default([]),
  extras: z.array(z.object({ extraId: z.uuid(), qty: z.number().positive().max(1000).default(1) })).max(40).default([]),
  payments: z.array(paymentSchema).max(5).default([]),
});
const cancelSchema = z.object({ reason: z.string().trim().min(3).max(300), keepPaid: z.boolean().default(false) });
const refundSchema = z.object({
  amount: z.number().positive().max(1e10), method,
  reason: z.string().trim().min(3).max(300), releaseBookings: z.boolean().default(false),
});
const decideSchema = z.object({ approve: z.boolean(), note: z.string().trim().max(300).nullish() });
const paystackSchema = z.object({ amount: z.number().positive().max(1e10).optional() });
const listQuery = z.object({
  date: z.iso.date().optional(), q: z.string().trim().max(80).optional(),
  status: z.enum(['open', 'paid', 'cancelled']).optional(),
});

// Local-day boundaries in the unit's time zone ($1 = unit, $2 = date).
const DAY = `tstzrange(($2::date)::timestamp AT TIME ZONE (SELECT time_zone FROM business_unit WHERE id = $1),
                       ($2::date + 1)::timestamp AT TIME ZONE (SELECT time_zone FROM business_unit WHERE id = $1))`;

const num = (v) => (v === null || v === undefined ? null : Number(v));

async function settingsOf(c, businessUnitId) {
  const rows = (await c.query(
    `SELECT key, value FROM business_unit_setting WHERE business_unit_id = $1
      AND key IN ('tax.vat_pct', 'sales.receipt_footer', 'sales.promo_until', 'sales.promo_label', 'online.deposit_pct', 'online.enabled', 'chat.whatsapp')`,
    [businessUnitId])).rows;
  const get = (k) => rows.find((r) => r.key === k)?.value;
  return {
    vatPct: Number(get('tax.vat_pct') ?? 0), receiptFooter: get('sales.receipt_footer') ?? '', refundCapPct: 50,
    promoUntil: get('sales.promo_until') ?? null, promoLabel: get('sales.promo_label') ?? 'Early-bird promo prices',
    depositPct: Number(get('online.deposit_pct') ?? 75), onlineEnabled: get('online.enabled') === true,
    chatWhatsapp: get('chat.whatsapp') ?? '',
  };
}

/** Where Paystack sends the customer's phone after paying: the public "payment received" page. */
function publicBase(req) {
  if (config.publicUrl) return config.publicUrl;
  const origin = String(req.headers?.origin ?? '');
  if (/^https?:\/\/[a-z0-9.:-]+$/i.test(origin)) return origin;
  throw new Error('PUBLIC_URL is not set.');
}

/** Paystack needs an email for every payment; a walk-in without one gets a receipt address on our domain. */
function payerEmail(req, customerEmail, saleNumber) {
  if (customerEmail) return customerEmail;
  let host = 'oralifestyle.ng';
  try { host = new URL(publicBase(req)).hostname || host; } catch { /* keep the default */ }
  if (!host.includes('.') || host === 'localhost') host = 'example.com';
  return `pos+${saleNumber.toLowerCase()}@${host}`;
}

async function saleDetail(c, businessUnitId, id) {
  const sale = (await c.query(
    `SELECT s.*, c.full_name AS customer_name, c.phone AS customer_phone, c.email AS customer_email,
            p.name AS package_name, sec.user_name(s.created_by) AS created_by_name,
            sec.user_name(s.cancelled_by) AS cancelled_by_name, bu.name AS unit_name, bu.time_zone,
            ch.sum_of(s.id, 'payment') AS paid, ch.sum_of(s.id, 'refund') AS refunded,
            ch.sum_of(s.id, 'writeoff') AS written_off, ch.balance_due(s.id) AS balance_due,
            le.name AS legal_name
       FROM studio_sale s JOIN customer c ON c.id = s.customer_id JOIN business_unit bu ON bu.id = s.business_unit_id
       LEFT JOIN legal_entity le ON le.id = bu.legal_entity_id
       LEFT JOIN sales_package p ON p.id = s.package_id
      WHERE s.id = $1 AND s.business_unit_id = $2`, [id, businessUnitId])).rows[0];
  if (!sale) return null;
  const lines = (await c.query(
    `SELECT l.id::int AS id, l.line_type, l.description, l.qty, l.unit_price, l.amount, l.appointment_id, l.service_id, l.extra_id,
            a.booking_ref, a.status AS appointment_status, a.starts_at, a.ends_at
       FROM studio_sale_line l LEFT JOIN appointment a ON a.id = l.appointment_id
      WHERE l.sale_id = $1 ORDER BY l.line_type, l.id`, [id])).rows;
  const entries = (await c.query(
    `SELECT e.id::int AS id, e.entry_type, e.method, e.channel, e.amount, e.reference, e.description,
            sec.user_name(e.posted_by) AS posted_by_name, e.posted_at
       FROM studio_sale_entry e WHERE e.sale_id = $1 ORDER BY e.id`, [id])).rows;
  const refunds = (await c.query(
    `SELECT r.id, r.amount, r.method, r.reason, r.release_bookings, r.status, r.pct_of_paid,
            sec.user_name(r.requested_by) AS requested_by_name, r.requested_by, r.requested_at,
            sec.user_name(r.decided_by) AS decided_by_name, r.decided_at, r.decision_note
       FROM studio_refund r WHERE r.sale_id = $1 ORDER BY r.requested_at`, [id])).rows;
  const requests = (await c.query(
    `SELECT reference, amount, gateway, payment_url, status, created_at, expires_at, paid_at, gateway_data ->> 'problem' AS problem
       FROM studio_payment_request WHERE sale_id = $1 ORDER BY created_at DESC`, [id])).rows;
  const rights = (await c.query(
    `SELECT ch.is_system_owner() AS is_owner, sec.has_perm('refunds.approve', $1) AS can_approve,
            sec.has_scope($1, 'FIN', true) AS can_take_payment`, [businessUnitId])).rows[0];
  const settings = await settingsOf(c, businessUnitId);
  return { ...sale, lines, entries, refunds, requests, rights, receiptFooter: settings.receiptFooter, refundCapPct: settings.refundCapPct };
}

export function contentHouseRoutes() {
  const router = Router();

  // ---------------- pricelist ----------------
  router.get('/:businessUnitId/pricelist', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    res.json(await req.db(async (c) => {
      const unit = (await c.query(
        `SELECT id, name, unit_type, time_zone, sec.has_scope(id, 'CFG', true) AS can_edit FROM business_unit WHERE id = $1`,
        [businessUnitId])).rows[0];
      if (!unit) throw notFound('Business unit not found.');
      const backgrounds = (await c.query(
        `SELECT s.id AS service_id, s.code, s.name, s.description, s.price, s.min_slots AS min_hours, s.max_slots AS max_hours,
                s.is_active, s.online_bookable, s.price_confirmed, s.sort_order, s.photo_url, s.accent,
                (SELECT sr.resource_id FROM service_resource sr WHERE sr.service_id = s.id ORDER BY sr.role LIMIT 1) AS resource_id
           FROM bookable_service s WHERE s.business_unit_id = $1 AND s.sales_background
          ORDER BY s.sort_order, s.name`, [businessUnitId])).rows;
      const extras = (await c.query(
        `SELECT id, code, name, description, per_hour, price, price_confirmed, is_test, is_active, sort_order
           FROM sales_extra WHERE business_unit_id = $1 ORDER BY is_test, sort_order, name`, [businessUnitId])).rows;
      const packages = (await c.query(
        `SELECT id, code, name, description, min_backgrounds, discount_pct, price_confirmed, is_active
           FROM sales_package WHERE business_unit_id = $1 ORDER BY name`, [businessUnitId])).rows;
      return { unit, backgrounds, extras, packages, settings: await settingsOf(c, businessUnitId) };
    }));
  });

  // A new background: its own bookable set (resource), with the same opening hours as the first one.
  router.post('/:businessUnitId/backgrounds', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const b = parse(backgroundSchema, req.body);
    if (b.maxHours < b.minHours) throw badRequest('Maximum hours must be at least the minimum.');
    const row = await req.db(async (c) => {
      const r = (await c.query(
        `INSERT INTO bookable_resource (tenant_id, business_unit_id, kind, name) VALUES (sec.current_tenant_id(), $1, 'booth', $2) RETURNING id`,
        [businessUnitId, b.name])).rows[0];
      const hours = (await c.query(
        `SELECT coalesce(jsonb_agg(jsonb_build_object('weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'),
                  'closes', CASE WHEN h.closes = '24:00' THEN '24:00' ELSE to_char(h.closes, 'HH24:MI') END)), '[]') AS hours
           FROM resource_hours h WHERE h.resource_id = (
             SELECT sr.resource_id FROM bookable_service s JOIN service_resource sr ON sr.service_id = s.id
              WHERE s.business_unit_id = $1 AND s.sales_background ORDER BY s.sort_order LIMIT 1)`, [businessUnitId])).rows[0].hours;
      const fallback = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opens: '09:00', closes: '18:00' }));
      await c.query('SELECT bk.set_hours($1, $2)', [r.id, JSON.stringify(hours.length ? hours : fallback)]);
      const s = (await c.query(
        `INSERT INTO bookable_service (tenant_id, business_unit_id, code, name, description, mode, duration_min, buffer_min,
                                       min_slots, max_slots, price, sales_background, price_confirmed,
                                       sort_order)
         VALUES (sec.current_tenant_id(), $1, $2, $3, $4, 'slot', 60, 0, $5, $6, $7, true, true,
                 (SELECT coalesce(max(sort_order), 0) + 1 FROM bookable_service WHERE business_unit_id = $1 AND sales_background))
         RETURNING id`, [businessUnitId, b.code, b.name, b.description, b.minHours, b.maxHours, b.price])).rows[0];
      await c.query(`INSERT INTO service_resource (tenant_id, service_id, resource_id, business_unit_id, role)
                     VALUES (sec.current_tenant_id(), $1, $2, $3, 'background')`, [s.id, r.id, businessUnitId]);
      return { serviceId: s.id, resourceId: r.id };
    });
    res.status(201).json(row);
  });

  router.patch('/:businessUnitId/backgrounds/:id', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const b = parse(backgroundPatch, req.body);
    await req.db(async (c) => {
      const s = (await c.query(
        `UPDATE bookable_service SET name = coalesce($3, name), description = coalesce($4, description), price = coalesce($5, price),
                min_slots = coalesce($6, min_slots), max_slots = coalesce($7, max_slots), is_active = coalesce($8, is_active),
                online_bookable = coalesce($9, online_bookable),
                price_confirmed = price_confirmed OR $10::boolean OR $5::numeric IS NOT NULL,
                photo_url = CASE WHEN $11::boolean THEN nullif($12, '') ELSE photo_url END,
                accent = CASE WHEN $13::boolean THEN nullif($14, '') ELSE accent END
          WHERE id = $1 AND business_unit_id = $2 AND sales_background RETURNING id`,
        [id, businessUnitId, b.name ?? null, b.description ?? null, b.price ?? null, b.minHours ?? null, b.maxHours ?? null,
          b.isActive ?? null, b.onlineBookable ?? null, b.confirm ?? false,
          b.photoUrl !== undefined, b.photoUrl ?? null, b.accent !== undefined, b.accent ?? null])).rows[0];
      if (!s) throw notFound('Background not found.');
      if (b.name || b.isActive !== undefined) {
        await c.query(
          `UPDATE bookable_resource SET name = coalesce($2, name), is_active = coalesce($3, is_active)
            WHERE id IN (SELECT sr.resource_id FROM service_resource sr JOIN bookable_service sv ON sv.id=sr.service_id WHERE sr.service_id = $1 AND sv.code <> 'FULLHOUSE')`, [id, b.name ?? null, b.isActive ?? null]);
      }
    });
    res.status(204).end();
  });

  router.post('/:businessUnitId/extras', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const b = parse(extraSchema, req.body);
    const row = await req.db(async (c) => (await c.query(
      `INSERT INTO sales_extra (tenant_id, business_unit_id, code, name, description, per_hour, price, sort_order)
       VALUES (sec.current_tenant_id(), $1, $2, $3, $4, $5, $6,
               (SELECT coalesce(max(sort_order), 0) + 1 FROM sales_extra WHERE business_unit_id = $1 AND NOT is_test)) RETURNING id`,
      [businessUnitId, b.code, b.name, b.description, b.perHour, b.price])).rows[0]);
    res.status(201).json(row);
  });

  router.patch('/:businessUnitId/extras/:id', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const b = parse(extraPatch, req.body);
    const n = await req.db(async (c) => (await c.query(
      `UPDATE sales_extra SET name = coalesce($3, name), description = coalesce($4, description), per_hour = coalesce($5, per_hour),
              price = coalesce($6, price), is_active = coalesce($7, is_active),
              price_confirmed = price_confirmed OR $8::boolean OR $6::numeric IS NOT NULL
        WHERE id = $1 AND business_unit_id = $2`,
      [id, businessUnitId, b.name ?? null, b.description ?? null, b.perHour ?? null, b.price ?? null, b.isActive ?? null, b.confirm ?? false])).rowCount);
    if (!n) throw notFound('Extra not found.');
    res.status(204).end();
  });

  router.post('/:businessUnitId/packages', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const b = parse(packageSchema, req.body);
    const row = await req.db(async (c) => (await c.query(
      `INSERT INTO sales_package (tenant_id, business_unit_id, code, name, description, min_backgrounds, discount_pct)
       VALUES (sec.current_tenant_id(), $1, $2, $3, $4, $5, $6) RETURNING id`,
      [businessUnitId, b.code, b.name, b.description, b.minBackgrounds, b.discountPct])).rows[0]);
    res.status(201).json(row);
  });

  router.patch('/:businessUnitId/packages/:id', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const b = parse(packagePatch, req.body);
    const n = await req.db(async (c) => (await c.query(
      `UPDATE sales_package SET name = coalesce($3, name), description = coalesce($4, description),
              min_backgrounds = coalesce($5, min_backgrounds), discount_pct = coalesce($6, discount_pct), is_active = coalesce($7, is_active)
        WHERE id = $1 AND business_unit_id = $2`,
      [id, businessUnitId, b.name ?? null, b.description ?? null, b.minBackgrounds ?? null, b.discountPct ?? null, b.isActive ?? null])).rowCount);
    if (!n) throw notFound('Package not found.');
    res.status(204).end();
  });

  router.put('/:businessUnitId/settings', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const b = parse(settingsSchema, req.body);
    await req.db(async (c) => {
      const put = (key, value) => c.query(
        `INSERT INTO business_unit_setting (tenant_id, business_unit_id, key, value) VALUES (sec.current_tenant_id(), $1, $2, $3)
         ON CONFLICT (business_unit_id, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [businessUnitId, key, JSON.stringify(value)]);
      if (b.vatPct !== undefined) await put('tax.vat_pct', b.vatPct);
      if (b.receiptFooter !== undefined) await put('sales.receipt_footer', b.receiptFooter);
      if (b.promoUntil !== undefined) await put('sales.promo_until', b.promoUntil);
      if (b.promoLabel !== undefined) await put('sales.promo_label', b.promoLabel);
      if (b.depositPct !== undefined) await put('online.deposit_pct', b.depositPct);
      if (b.chatWhatsapp !== undefined) {
        const d = waDigits(b.chatWhatsapp);
        await put('chat.whatsapp', d ? `+${d}` : '');
      }
    });
    res.status(204).end();
  });

  // Taps on the chat page's WhatsApp button, per platform: the last `days` days, today and in total.
  router.get('/:businessUnitId/chat-taps', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const { days } = parse(tapQuery, req.query);
    const rows = await req.db(async (c) => (await c.query(
      `WITH today AS (SELECT (now() AT TIME ZONE time_zone)::date AS d FROM business_unit WHERE id = $1)
       SELECT source,
              sum(taps) FILTER (WHERE day > (SELECT d FROM today) - $2::int)::int AS recent,
              sum(taps) FILTER (WHERE day = (SELECT d FROM today))::int AS today,
              sum(taps)::int AS total
         FROM chat_tap WHERE business_unit_id = $1 GROUP BY source`, [businessUnitId, days])).rows);
    const by = new Map(rows.map((r) => [r.source, r]));
    const sources = CHAT_SOURCES.map((source) => ({
      source, recent: by.get(source)?.recent ?? 0, today: by.get(source)?.today ?? 0, total: by.get(source)?.total ?? 0,
    }));
    res.json({ days, sources });
  });

  // ---------------- the desk ----------------
  // One local day: each background with its hours and bookings (sold at the desk, online or by phone).
  router.get('/:businessUnitId/board', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const { date } = parse(dateQuery, req.query);
    await sweepQuietly(req.auth?.tenantId, null, { correlationId: req.correlationId, ip: req.ip });
    res.json(await req.db(async (c) => {
      const backgrounds = (await c.query(
        `SELECT s.id AS service_id,
                CASE WHEN (SELECT count(*) FROM service_resource o JOIN bookable_service os ON os.id = o.service_id
                            WHERE o.resource_id = r.id AND os.sales_background AND os.is_active AND os.code <> 'FULLHOUSE') > 1 THEN r.name ELSE s.name END AS name,
                s.price, s.min_slots AS min_hours, s.max_slots AS max_hours, r.id AS resource_id,
                coalesce((SELECT jsonb_agg(jsonb_build_object('opens', to_char(h.opens, 'HH24:MI'),
                                  'closes', CASE WHEN h.closes = '24:00' THEN '24:00' ELSE to_char(h.closes, 'HH24:MI') END) ORDER BY h.opens)
                            FROM resource_hours h WHERE h.resource_id = r.id AND h.weekday = extract(isodow FROM $2::date)), '[]') AS hours,
                coalesce((SELECT jsonb_agg(jsonb_build_object('from', lower(b.during), 'to', upper(b.during), 'reason', b.reason))
                            FROM resource_block b WHERE b.resource_id = r.id AND b.during && ${DAY}), '[]') AS blocks,
                coalesce((SELECT jsonb_agg(jsonb_build_object('appointmentId', a.id, 'bookingRef', a.booking_ref, 'status', a.status,
                                  'from', lower(ar.during), 'to', upper(ar.during), 'customer', cu.full_name, 'source', a.source,
                                  'saleId', a.sale_id, 'saleNumber', ss.sale_number) ORDER BY lower(ar.during))
                            FROM appointment_resource ar JOIN appointment a ON a.id = ar.appointment_id
                            JOIN customer cu ON cu.id = a.customer_id LEFT JOIN studio_sale ss ON ss.id = a.sale_id
                           WHERE ar.resource_id = r.id AND ar.is_active AND ar.during && ${DAY} AND a.status <> 'cancelled'), '[]') AS bookings
           FROM bookable_service s
           JOIN LATERAL (SELECT sr.resource_id FROM service_resource sr WHERE sr.service_id = s.id ORDER BY sr.role LIMIT 1) x ON true
           JOIN bookable_resource r ON r.id = x.resource_id
          WHERE s.business_unit_id = $1 AND s.sales_background AND s.is_active AND s.code <> 'FULLHOUSE'
            AND NOT EXISTS (SELECT 1 FROM service_resource o JOIN bookable_service os ON os.id = o.service_id
                             WHERE o.resource_id = r.id AND os.sales_background AND os.is_active AND os.code <> 'FULLHOUSE' AND os.id <> s.id
                               AND (os.sort_order, os.id::text) < (s.sort_order, s.id::text))
          ORDER BY s.sort_order, r.id`, [businessUnitId, date])).rows;
      const tz = (await c.query('SELECT time_zone FROM business_unit WHERE id = $1', [businessUnitId])).rows[0]?.time_zone;
      return { date, timeZone: tz, backgrounds };
    }));
  });

  // The figures at the top of the sales point for a day.
  router.get('/:businessUnitId/dashboard', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const { date } = parse(dateQuery, req.query);
    await sweepQuietly(req.auth?.tenantId, null, { correlationId: req.correlationId, ip: req.ip });
    res.json(await req.db(async (c) => {
      const k = (await c.query(
        `SELECT count(*) FILTER (WHERE s.status <> 'cancelled')::int AS sales,
                coalesce(sum(s.total) FILTER (WHERE s.status <> 'cancelled'), 0) AS sold,
                coalesce(sum(s.discount_amount) FILTER (WHERE s.status <> 'cancelled'), 0) AS discounts,
                count(DISTINCT s.customer_id) FILTER (WHERE s.status <> 'cancelled')::int AS customers,
                count(*) FILTER (WHERE s.status = 'cancelled')::int AS cancelled
           FROM studio_sale s WHERE s.business_unit_id = $1 AND s.created_at <@ ${DAY}`, [businessUnitId, date])).rows[0];
      const money = (await c.query(
        `SELECT coalesce(sum(amount) FILTER (WHERE entry_type = 'payment'), 0) AS collected,
                coalesce(sum(amount) FILTER (WHERE entry_type = 'refund'), 0) AS refunded
           FROM studio_sale_entry WHERE business_unit_id = $1 AND posted_at <@ ${DAY}`, [businessUnitId, date])).rows[0];
      const owed = (await c.query(
        `SELECT coalesce(sum(ch.balance_due(id)), 0) AS owed, count(*)::int AS open_sales
           FROM studio_sale WHERE business_unit_id = $1 AND status = 'open'`, [businessUnitId])).rows[0];
      const hours = (await c.query(
        `SELECT coalesce(sum(a.slots), 0)::int AS hours, count(*)::int AS bookings
           FROM appointment a JOIN bookable_service s ON s.id = a.service_id
          WHERE a.business_unit_id = $1 AND s.sales_background AND a.status <> 'cancelled' AND a.starts_at <@ ${DAY}`,
        [businessUnitId, date])).rows[0];
      const pending = (await c.query(
        `SELECT count(*)::int AS n FROM studio_refund WHERE business_unit_id = $1 AND status = 'pending'`, [businessUnitId])).rows[0].n;
      const week = (await c.query(
        `SELECT to_char(d, 'YYYY-MM-DD') AS day,
                coalesce((SELECT sum(e.amount) FROM studio_sale_entry e WHERE e.business_unit_id = $1 AND e.entry_type = 'payment'
                           AND e.posted_at <@ tstzrange(d::timestamp AT TIME ZONE bu.time_zone, (d + 1)::timestamp AT TIME ZONE bu.time_zone)), 0)
              - coalesce((SELECT sum(e.amount) FROM studio_sale_entry e WHERE e.business_unit_id = $1 AND e.entry_type = 'refund'
                           AND e.posted_at <@ tstzrange(d::timestamp AT TIME ZONE bu.time_zone, (d + 1)::timestamp AT TIME ZONE bu.time_zone)), 0) AS net
           FROM business_unit bu, generate_series($2::date - 6, $2::date, interval '1 day') g(d0), LATERAL (SELECT g.d0::date AS d) x
          WHERE bu.id = $1 ORDER BY d`, [businessUnitId, date])).rows;
      return {
        sales: k.sales, sold: num(k.sold), discounts: num(k.discounts), customers: k.customers, cancelled: k.cancelled,
        collected: num(money.collected), refunded: num(money.refunded), owed: num(owed.owed), openSales: owed.open_sales,
        bookedHours: hours.hours, bookings: hours.bookings, pendingRefunds: pending,
        week: week.map((w) => ({ day: w.day, net: num(w.net) })),
      };
    }));
  });

  router.get('/:businessUnitId/sales', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const q = parse(listQuery, req.query);
    res.json(await req.db(async (c) => (await c.query(
      `SELECT s.id, s.sale_number, s.status, s.total, s.discount_amount, s.created_at, s.source, c.full_name AS customer_name, c.phone AS customer_phone,
              p.name AS package_name, sec.user_name(s.created_by) AS created_by_name,
              ch.sum_of(s.id, 'payment') AS paid, ch.sum_of(s.id, 'refund') AS refunded, ch.balance_due(s.id) AS balance_due,
              (SELECT string_agg(DISTINCT sv.name, ', ') FROM studio_sale_line l JOIN bookable_service sv ON sv.id = l.service_id WHERE l.sale_id = s.id) AS backgrounds,
              EXISTS (SELECT 1 FROM studio_refund r WHERE r.sale_id = s.id AND r.status = 'pending') AS refund_pending
         FROM studio_sale s JOIN customer c ON c.id = s.customer_id LEFT JOIN sales_package p ON p.id = s.package_id
        WHERE s.business_unit_id = $1
          AND ($2::date IS NULL OR s.created_at <@ ${DAY})
          AND ($3::text IS NULL OR s.sale_number ILIKE '%' || $3 || '%' OR c.full_name ILIKE '%' || $3 || '%' OR c.phone ILIKE '%' || $3 || '%')
          AND ($4::studio_sale_status IS NULL OR s.status = $4)
        ORDER BY s.created_at DESC LIMIT 200`,
      [businessUnitId, q.date ?? null, q.q || null, q.status ?? null])).rows));
  });

  router.get('/:businessUnitId/sales/:id', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const data = await req.db((c) => saleDetail(c, businessUnitId, id));
    if (!data) throw notFound('Sale not found.');
    res.json(data);
  });

  router.post('/:businessUnitId/sales', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const b = parse(saleSchema, req.body);
    const id = await req.db(async (c) => (await c.query(
      'SELECT ch.create_sale($1, $2, $3, $4, $5, $6, $7, $8) AS id',
      [businessUnitId, b.customerId, b.packageId ?? null, JSON.stringify(b.backgrounds), JSON.stringify(b.extras),
        JSON.stringify(b.payments), b.source, b.notes ?? null])).rows[0].id);
    res.status(201).json({ id });
  });

  const inUnit = async (c, id, businessUnitId) => {
    const s = (await c.query('SELECT 1 FROM studio_sale WHERE id = $1 AND business_unit_id = $2', [id, businessUnitId])).rows[0];
    if (!s) throw notFound('Sale not found.');
  };

  router.post('/:businessUnitId/sales/:id/payments', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const b = parse(paymentSchema, req.body);
    const entryId = await req.db(async (c) => {
      await inUnit(c, id, businessUnitId);
      return (await c.query('SELECT ch.add_payment($1, $2, $3, $4, $5) AS id',
        [id, b.method, b.amount, b.reference ?? null, b.channel ?? (b.method === 'card' ? 'bank_pos' : 'desk')])).rows[0].id;
    });
    res.status(201).json({ id: Number(entryId) });
  });

  router.post('/:businessUnitId/sales/:id/cancel', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const b = parse(cancelSchema, req.body);
    await req.db(async (c) => { await inUnit(c, id, businessUnitId); await c.query('SELECT ch.cancel_sale($1, $2, $3)', [id, b.reason, b.keepPaid]); });
    res.status(204).end();
  });

  // ---------------- refunds ----------------
  router.post('/:businessUnitId/sales/:id/refunds', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const b = parse(refundSchema, req.body);
    const refundId = await req.db(async (c) => {
      await inUnit(c, id, businessUnitId);
      return (await c.query('SELECT ch.request_refund($1, $2, $3, $4, $5) AS id', [id, b.amount, b.method, b.reason, b.releaseBookings])).rows[0].id;
    });
    res.status(201).json({ id: refundId });
  });

  router.get('/:businessUnitId/refunds', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    res.json(await req.db(async (c) => (await c.query(
      `SELECT r.id, r.sale_id, s.sale_number, c.full_name AS customer_name, r.amount, r.method, r.reason, r.release_bookings,
              r.status, r.pct_of_paid, sec.user_name(r.requested_by) AS requested_by_name, r.requested_at,
              sec.user_name(r.decided_by) AS decided_by_name, r.decided_at, r.decision_note, ch.sum_of(s.id, 'payment') AS paid
         FROM studio_refund r JOIN studio_sale s ON s.id = r.sale_id JOIN customer c ON c.id = s.customer_id
        WHERE r.business_unit_id = $1 ORDER BY (r.status = 'pending') DESC, r.requested_at DESC LIMIT 200`, [businessUnitId])).rows));
  });

  router.post('/:businessUnitId/refunds/:id/decide', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const b = parse(decideSchema, req.body);
    await req.db(async (c) => {
      const r = (await c.query('SELECT 1 FROM studio_refund WHERE id = $1 AND business_unit_id = $2', [id, businessUnitId])).rows[0];
      if (!r) throw notFound('Refund not found.');
      await c.query('SELECT ch.decide_refund($1, $2, $3)', [id, b.approve, b.note ?? null]);
    });
    res.status(204).end();
  });

  // ---------------- Paystack link / QR at the desk ----------------
  router.post('/:businessUnitId/sales/:id/paystack', async (req, res) => {
    const { businessUnitId, id } = parse(idParams, req.params);
    const b = parse(paystackSchema, req.body ?? {});
    const g = gateway();
    const reference = `POS-${crypto.randomBytes(12).toString('base64url')}`;
    const s = await req.db(async (c) => {
      const sale = (await c.query(
        `SELECT s.sale_number, ch.balance_due(s.id) AS due, c.email FROM studio_sale s JOIN customer c ON c.id = s.customer_id
          WHERE s.id = $1 AND s.business_unit_id = $2`, [id, businessUnitId])).rows[0];
      if (!sale) throw notFound('Sale not found.');
      const amount = b.amount ?? Number(sale.due);
      await c.query('SELECT ch.start_request($1, $2, $3, $4, $5)', [id, amount, reference, g.name, 30]);
      return { ...sale, amount };
    });
    const { url } = await g.initialize({
      email: payerEmail(req, s.email, s.sale_number), amount: s.amount, reference,
      callbackUrl: `${publicBase(req)}/book/pos-paid/${reference}`,
      metadata: { kind: 'content_house_sale', sale_id: id, sale_number: s.sale_number },
    });
    await req.db((c) => c.query('SELECT ch.set_request_url($1, $2)', [reference, url]));
    res.status(201).json({ reference, url, amount: s.amount, gateway: g.name });
  });

  router.post('/:businessUnitId/sales/:id/paystack/:reference/check', async (req, res) => {
    const { businessUnitId, id, reference } = parse(refParams, req.params);
    const q = await req.db(async (c) => (await c.query(
      `SELECT reference, amount, currency, status, gateway_data FROM studio_payment_request
        WHERE reference = $1 AND sale_id = $2 AND business_unit_id = $3`, [reference, id, businessUnitId])).rows[0]);
    if (!q) throw notFound('Payment not found.');
    if (q.status === 'paid') return res.json({ status: 'paid' });
    if (q.status !== 'pending') return res.json({ status: q.status });
    const result = await gateway().verify(reference, { gateway_data: q.gateway_data, amount_due: q.amount, currency: q.currency });
    if (result.status === 'pending' || result.status === 'unknown' || result.status === 'ongoing') return res.json({ status: 'pending' });
    const status = await req.db(async (c) => (await c.query('SELECT ch.apply_gateway_result($1, $2, $3, $4) AS s',
      [reference, result.status, result.amount ?? 0, result.currency ?? 'NGN'])).rows[0].s);
    res.json({ status });
  });

  // ---------------- daily sales report ----------------
  router.get('/:businessUnitId/report', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const { date } = parse(dateQuery, req.query);
    res.json(await req.db(async (c) => {
      const totals = (await c.query(
        `SELECT count(*) FILTER (WHERE status <> 'cancelled')::int AS sales, count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
                coalesce(sum(background_total + extras_total) FILTER (WHERE status <> 'cancelled'), 0) AS list_value,
                coalesce(sum(discount_amount) FILTER (WHERE status <> 'cancelled'), 0) AS discounts,
                coalesce(sum(vat_amount) FILTER (WHERE status <> 'cancelled'), 0) AS vat,
                coalesce(sum(total) FILTER (WHERE status <> 'cancelled'), 0) AS sold
           FROM studio_sale WHERE business_unit_id = $1 AND created_at <@ ${DAY}`, [businessUnitId, date])).rows[0];
      const byMethod = (await c.query(
        `SELECT method, channel, entry_type, count(*)::int AS n, sum(amount) AS amount
           FROM studio_sale_entry WHERE business_unit_id = $1 AND posted_at <@ ${DAY} AND entry_type IN ('payment', 'refund')
          GROUP BY method, channel, entry_type ORDER BY entry_type, method, channel`, [businessUnitId, date])).rows;
      const byBackground = (await c.query(
        `SELECT sv.name, sum(l.qty)::numeric AS hours, sum(l.amount) AS amount, count(*)::int AS bookings
           FROM studio_sale_line l JOIN studio_sale s ON s.id = l.sale_id JOIN bookable_service sv ON sv.id = l.service_id
          WHERE l.business_unit_id = $1 AND l.line_type = 'background' AND s.status <> 'cancelled' AND s.created_at <@ ${DAY}
          GROUP BY sv.name, sv.sort_order ORDER BY sv.sort_order, sv.name`, [businessUnitId, date])).rows;
      const byExtra = (await c.query(
        `SELECT x.name, sum(l.qty)::numeric AS qty, sum(l.amount) AS amount
           FROM studio_sale_line l JOIN studio_sale s ON s.id = l.sale_id JOIN sales_extra x ON x.id = l.extra_id
          WHERE l.business_unit_id = $1 AND s.status <> 'cancelled' AND s.created_at <@ ${DAY}
          GROUP BY x.name ORDER BY sum(l.amount) DESC`, [businessUnitId, date])).rows;
      const byStaff = (await c.query(
        `SELECT sec.user_name(e.posted_by) AS staff,
                coalesce(sum(e.amount) FILTER (WHERE e.entry_type = 'payment' AND e.method = 'cash'), 0) AS cash,
                coalesce(sum(e.amount) FILTER (WHERE e.entry_type = 'payment' AND e.method = 'card'), 0) AS card,
                coalesce(sum(e.amount) FILTER (WHERE e.entry_type = 'payment' AND e.method = 'transfer'), 0) AS transfer,
                coalesce(sum(e.amount) FILTER (WHERE e.entry_type = 'refund'), 0) AS refunds
           FROM studio_sale_entry e WHERE e.business_unit_id = $1 AND e.posted_at <@ ${DAY} AND e.entry_type IN ('payment', 'refund')
          GROUP BY e.posted_by ORDER BY 1`, [businessUnitId, date])).rows;
      const refunds = (await c.query(
        `SELECT s.sale_number, r.amount, r.method, r.reason, r.pct_of_paid, sec.user_name(r.requested_by) AS requested_by_name,
                sec.user_name(r.decided_by) AS decided_by_name, r.status
           FROM studio_refund r JOIN studio_sale s ON s.id = r.sale_id
          WHERE r.business_unit_id = $1 AND (r.decided_at <@ ${DAY} OR (r.status = 'pending' AND r.requested_at <@ ${DAY}))
          ORDER BY r.requested_at`, [businessUnitId, date])).rows;
      const sales = (await c.query(
        `SELECT s.id, s.sale_number, s.status, s.total, s.discount_amount, c.full_name AS customer_name, s.created_at,
                ch.sum_of(s.id, 'payment') AS paid, ch.balance_due(s.id) AS balance_due
           FROM studio_sale s JOIN customer c ON c.id = s.customer_id
          WHERE s.business_unit_id = $1 AND s.created_at <@ ${DAY} ORDER BY s.created_at`, [businessUnitId, date])).rows;
      const paid = byMethod.filter((m) => m.entry_type === 'payment').reduce((t, m) => t + Number(m.amount), 0);
      const refunded = byMethod.filter((m) => m.entry_type === 'refund').reduce((t, m) => t + Number(m.amount), 0);
      return {
        date, totals: { ...totals, collected: paid, refunded, net: paid - refunded },
        byMethod, byBackground, byExtra, byStaff, refunds, sales, gateway: gatewayName(),
      };
    }));
  });

  // Who may do what here (for showing the right buttons; the database enforces it again).
  router.get('/:businessUnitId/rights', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const r = await req.db(async (c) => (await c.query(
      `SELECT sec.has_scope($1, 'FIN', true) AND sec.has_scope($1, 'OPS', true) AS can_sell,
              sec.has_scope($1, 'FIN', true) AS can_take_payment, sec.has_scope($1, 'CFG', true) AS can_edit_pricelist,
              sec.has_perm('refunds.approve', $1) OR ch.is_system_owner() AS can_approve_refunds, ch.is_system_owner() AS is_owner,
              sec.has_scope($1, 'FIN') AS can_see_sales`, [businessUnitId])).rows[0]);
    if (!r.can_see_sales && !r.can_edit_pricelist) throw forbidden();
    res.json({ ...r, gateway: gatewayName() });
  });

  return router;
}
