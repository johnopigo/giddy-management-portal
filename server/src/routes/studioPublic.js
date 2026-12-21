import crypto from 'node:crypto';
import { z } from 'zod';
import { parse } from '../lib/validate.js';
import { badRequest, notFound, HttpError } from '../lib/errors.js';
import { withContext } from '../db/context.js';
import { hashToken } from '../auth/tokens.js';
import { gateway, gatewayName } from '../payments/gateway.js';
import { sweepStudioHolds } from '../services/studioOnline.js';

// ---------------------------------------------------------------------------------------------
// The ORÄ Content Haus public booking page. A customer picks one or more sets, a date and a run of
// 60-minute sessions, and pays a deposit (75% by default) through Paystack. The booking is a
// Content Haus sale made by the tenant's "Online booking" system account, so the staff point of
// sale sees it at once and takes the balance at the studio. The database applies every rule
// (opening hours, double booking, the multi-set package, the deposit and the hold).
// ---------------------------------------------------------------------------------------------

const unitQuery = z.object({ unitId: z.uuid().optional() });
const dayQuery = unitQuery.extend({ date: z.iso.date() });
const rangeQuery = unitQuery.extend({ from: z.iso.date(), days: z.coerce.number().int().min(1).max(42).default(7) });
const tokenParam = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{40,60}$/) });
const bookingSchema = z.object({
  unitId: z.uuid().optional(),
  items: z.array(z.object({ serviceId: z.uuid(), startsAt: z.iso.datetime({ offset: true }), hours: z.int().min(1).max(24) })).min(1).max(12),
  notes: z.string().trim().max(1000).nullish(),
  guest: z.object({
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(7).max(30),
    email: z.email().max(200),
  }),
});

/** Registers the studio routes on the public router. `h` holds the shared public-page helpers. */
export function studioRoutes(router, writes, h) {
  const { resolveSlug, ctx, setting, findOrCreateCustomer, publicBase, checkAhead, digitsOf } = h;

  // The one unit that sells studio sessions online (or the one asked for).
  const studioUnit = async (c, unitId) => {
    const r = (await c.query(
      `SELECT bu.id, bu.name, bu.time_zone FROM business_unit bu
        WHERE bu.tenant_id = sec.current_tenant_id() AND bu.is_active AND bu.unit_type = 'content_studio'
          AND ($1::uuid IS NULL OR bu.id = $1)
          AND EXISTS (SELECT 1 FROM portal_unit_visibility pv WHERE pv.business_unit_id = bu.id AND pv.visible)
          AND (SELECT value FROM business_unit_setting WHERE business_unit_id = bu.id AND key = 'online.enabled') = 'true'::jsonb
        ORDER BY bu.name LIMIT 1`, [unitId ?? null])).rows[0];
    if (!r) throw notFound('Online booking for the studio is not open at the moment. Please call us.');
    return r;
  };

  // The sets on the public page. A set (one bookable space) can be sold more than one way: those are
  // options of the same set. A set can also have sides, like Flip and Flip II: each side is sold on
  // its own and "whole set" options (Flip & Flip II) take every side. Each side shows as its own set,
  // with the whole-set options added, and all of them share the one space, so two customers can
  // never hold the two sides in the same hour.
  const setsOf = async (c, unitId) => {
    const rows = (await c.query(
      `SELECT s.id, s.code, s.name, s.description, s.price, s.min_slots, s.max_slots, s.photo_url, s.accent, s.sort_order, s.whole_set,
              r.id AS resource_id, r.name AS resource_name
         FROM bookable_service s
         JOIN LATERAL (SELECT sr.resource_id FROM service_resource sr WHERE sr.service_id = s.id ORDER BY sr.role LIMIT 1) x ON true
         JOIN bookable_resource r ON r.id = x.resource_id AND r.is_active
        WHERE s.business_unit_id = $1 AND s.sales_background AND s.online_bookable AND s.is_active
        ORDER BY s.sort_order, s.name`, [unitId])).rows;
    const spaces = new Map();
    for (const s of rows.filter(s => s.code !== 'FULLHOUSE')) {
      if (!spaces.has(s.resource_id)) spaces.set(s.resource_id, []);
      spaces.get(s.resource_id).push(s);
    }
    const option = (s, label) => ({ serviceId: s.id, price: Number(s.price), minHours: s.min_slots, maxHours: s.max_slots, label });
    const cards = [];
    for (const [resourceId, services] of spaces) {
      const sides = services.filter((s) => !s.whole_set);
      const whole = services.filter((s) => s.whole_set);
      if (sides.length > 1 && whole.length > 0) {
        for (const side of sides) {
          const options = [option(side, `${side.name} only`), ...whole.map((w) => option(w, 'Both sides'))];
          cards.push({
            id: side.id, resourceId, name: side.name, description: side.description,
            photo: side.photo_url ?? null, accent: side.accent ?? whole.find((w) => w.accent)?.accent ?? null,
            sides: sides.map((x) => x.name), options,
          });
        }
        continue;
      }
      const multi = services.length > 1;
      const first = services[0];
      cards.push({
        id: resourceId, resourceId, name: multi ? first.resource_name : first.name, description: first.description,
        photo: services.find((s) => s.photo_url)?.photo_url ?? null, accent: services.find((s) => s.accent)?.accent ?? null,
        options: services.map((s) => option(s, multi ? (s.name.split(' · ')[1] ?? s.name) : 'Session')),
      });
    }
    for (const s of rows.filter(s => s.code === 'FULLHOUSE')) {
      cards.push({ id:s.id, resourceId:s.id, name:s.name, description:s.description, photo:s.photo_url, accent:s.accent,
        fullHouse:true, regularPrice:Number(s.price), discountPct:10,
        options:[{...option(s,'Session'),price:Math.round(Number(s.price)*90)/100}] });
    }
    return cards.map((card, i) => {
      const options = card.options.sort((a, b) => a.price - b.price);
      return { ...card, number: i + 1, fromPrice: Math.min(...options.map((o) => o.price)), options };
    });
  };

  const sweep = (req, t) => sweepStudioHolds(t.tenant_id, t.agent_id, { correlationId: req.correlationId, ip: req.ip })
    .catch((err) => console.error('studio hold sweep', err.message));

  // The short link (/studio): the tenant's public address when there is only one.
  router.get('/_site', async (req, res) => {
    const slug = (await withContext({ correlationId: req.correlationId }, (c) => c.query('SELECT web.default_slug() AS s'))).rows[0]?.s;
    if (!slug) throw notFound('Use the booking link you were given.');
    res.json({ slug });
  });

  router.get('/:slug/studio', async (req, res) => {
    const t = await resolveSlug(req);
    const q = parse(unitQuery, req.query);
    res.json(await withContext(ctx(req, t), async (c) => {
      const unit = await studioUnit(c, q.unitId);
      const pct = Number(await setting(c, unit.id, 'online.deposit_pct', 75));
      const promo = (await c.query(
        `SELECT (SELECT value #>> '{}' FROM business_unit_setting WHERE business_unit_id = $1 AND key = 'sales.promo_until') AS until,
                (SELECT value #>> '{}' FROM business_unit_setting WHERE business_unit_id = $1 AND key = 'sales.promo_label') AS label,
                to_char((now() AT TIME ZONE $2)::date, 'YYYY-MM-DD') AS today`, [unit.id, unit.time_zone])).rows[0];
      const { today } = promo;
      const pkg = (await c.query(
        `SELECT min_backgrounds, discount_pct FROM sales_package WHERE business_unit_id = $1 AND is_active
          ORDER BY discount_pct DESC, code LIMIT 1`, [unit.id])).rows[0];
      return {
        name: t.tenant_name, gateway: gatewayName(),
        unit: { id: unit.id, name: unit.name, timeZone: unit.time_zone },
        sets: await setsOf(c, unit.id),
        depositPct: pct,
        holdMinutes: Number(await setting(c, unit.id, 'online.hold_minutes', 15)),
        maxDaysAhead: Number(await setting(c, unit.id, 'online.max_days_ahead', 365)),
        promo: promo.until && promo.until >= today ? { until: promo.until, label: promo.label || 'Early-bird promo prices' } : null,
        package: pkg ? { minSets: pkg.min_backgrounds, discountPct: Number(pkg.discount_pct) } : null,
        hours: (await c.query(
          `SELECT to_char(min(h.opens), 'HH24:MI') AS opens, to_char(max(h.closes), 'HH24:MI') AS closes
             FROM resource_hours h
            WHERE h.resource_id IN (SELECT sr.resource_id FROM service_resource sr JOIN bookable_service s ON s.id = sr.service_id
                                     WHERE s.business_unit_id = $1 AND s.sales_background AND s.online_bookable AND s.is_active)`,
          [unit.id])).rows[0],
        today,
      };
    }));
  });

  // Every session of the day for every set, with whether it is free.
  router.get('/:slug/studio/availability', async (req, res) => {
    const t = await resolveSlug(req);
    const q = parse(dayQuery, req.query);
    await sweep(req, t);
    res.json(await withContext(ctx(req, t), async (c) => {
      const unit = await studioUnit(c, q.unitId);
      const sets = await setsOf(c, unit.id);
      const out = {};
      for (const s of sets) {
        const svc = s.options[0].serviceId;
        const all = (await c.query(
          `SELECT DISTINCT gs AT TIME ZONE $3 AS starts_at
             FROM service_resource sr JOIN resource_hours h ON h.resource_id = sr.resource_id AND h.weekday = extract(isodow FROM $2::date)
             CROSS JOIN LATERAL generate_series($2::date + h.opens, $2::date + h.closes - interval '60 minutes', interval '60 minutes') gs
            WHERE sr.service_id = $1 ORDER BY 1`, [svc, q.date, unit.time_zone])).rows.map((r) => r.starts_at.toISOString());
        const free = new Set((await c.query(`SELECT starts_at FROM bk.availability($1, $2, 1, '{}')`, [svc, q.date])).rows
          .map((r) => r.starts_at.toISOString()));
        out[s.id] = all.map((startsAt) => ({ startsAt, free: free.has(startsAt) }));
      }
      return { date: q.date, timeZone: unit.time_zone, sets: out };
    }));
  });

  // For a run of days (a week strip or a month): how many sessions each set still has free.
  router.get('/:slug/studio/days', async (req, res) => {
    const t = await resolveSlug(req);
    const q = parse(rangeQuery, req.query);
    res.json(await withContext(ctx(req, t), async (c) => {
      const unit = await studioUnit(c, q.unitId);
      const sets = await setsOf(c, unit.id);
      const days = {};
      for (const s of sets) {
        const rows = (await c.query(
          `SELECT to_char(d, 'YYYY-MM-DD') AS date, (SELECT count(*)::int FROM bk.availability($1, d::date, 1, '{}')) AS free
             FROM generate_series($2::date, $2::date + ($3::int - 1), interval '1 day') d`, [s.options[0].serviceId, q.from, q.days])).rows;
        for (const r of rows) (days[r.date] ??= {})[s.id] = r.free;
      }
      return { from: q.from, days };
    }));
  });

  router.post('/:slug/studio/bookings', writes, async (req, res) => {
    const t = await resolveSlug(req);
    const b = parse(bookingSchema, req.body);
    if (gatewayName() === 'none') throw new HttpError(503, 'Online payments are not set up yet. Please call us to book.');
    await sweep(req, t);
    const g = gateway();
    const token = crypto.randomBytes(32).toString('base64url');
    const reference = `POS-${crypto.randomBytes(12).toString('base64url')}`;
    const made = await withContext(ctx(req, t), async (c) => {
      const unit = await studioUnit(c, b.unitId);
      for (const i of b.items) await checkAhead(c, unit.id, i.startsAt);
      const perGuest = Number(await setting(c, unit.id, 'online.max_open_per_guest', 2));
      const perUnit = Number(await setting(c, unit.id, 'online.max_unpaid_holds', 20));
      const open = (await c.query(
        `SELECT count(*) FILTER (WHERE s.online_ip = $2::inet OR cu.email = $3::citext OR cu.phone_normalized = $4)::int AS mine,
                count(*)::int AS holds
           FROM studio_sale s JOIN customer cu ON cu.id = s.customer_id
          WHERE s.business_unit_id = $1 AND s.source = 'online' AND s.status = 'open' AND s.hold_expires_at > now()`,
        [unit.id, req.ip ?? null, b.guest.email, digitsOf(b.guest.phone)])).rows[0];
      if (open.mine >= perGuest) {
        throw new HttpError(429, 'You already have unpaid bookings waiting for a deposit. Pay for one first, or wait a few minutes.');
      }
      if (open.holds >= perUnit) throw new HttpError(503, 'Online booking is very busy right now. Please try again in a few minutes.');
      const { customerId, differ } = await findOrCreateCustomer(c, b.guest);
      const notes = [b.notes, differ ? `Booked online as ${b.guest.fullName}, ${b.guest.phone}, ${b.guest.email}: check the details with the customer.` : null]
        .filter(Boolean).join('\n');
      const row = (await c.query('SELECT * FROM ch.create_online_sale($1, $2, $3, $4, $5, $6, $7, $8, $9::inet)',
        [unit.id, customerId, JSON.stringify(b.items), notes, hashToken(token), reference, g.name,
          `/book/studio-booking/${token}`, req.ip ?? null])).rows[0];
      return { ...row, deposit: Number(row.deposit), total: Number(row.total), discount: Number(row.discount) };
    });
    let paymentUrl = null;
    if (made.deposit > 0) {
      try {
        ({ url: paymentUrl } = await g.initialize({
          email: b.guest.email, amount: made.deposit, reference, callbackUrl: `${publicBase(req)}/book/studio-booking/${token}`,
          metadata: { kind: 'content_haus_online', sale_number: made.sale_number },
        }));
        await withContext(ctx(req, t), (c) => c.query('SELECT ch.set_request_url($1, $2)', [reference, paymentUrl]));
      } catch (err) {
        // The sessions stay held; the guest can try paying again from their booking page.
        console.error('studio payment start', err.message);
      }
    }
    res.status(201).json({ token, saleNumber: made.sale_number, total: made.total, deposit: made.deposit, discount: made.discount, paymentUrl });
  });

  // ---------------- the guest's own booking (private link) ----------------
  const resolveToken = async (req) => {
    const { token } = parse(tokenParam, req.params);
    const t = (await withContext({ correlationId: req.correlationId },
      (c) => c.query('SELECT * FROM ch.resolve_online($1)', [hashToken(token)]))).rows[0];
    if (!t?.tenant_id || !t.agent_id) throw notFound('Booking not found. Check the link you were given.');
    return t;
  };
  const summaryOf = async (req, t) => {
    const s = (await withContext(ctx(req, t), (c) => c.query('SELECT ch.online_summary($1) AS s', [t.sale_id]))).rows[0].s;
    if (!s) throw notFound('Booking not found.');
    return s;
  };
  const view = (s) => {
    const { gatewayData, url, ...payment } = s.payment ?? {};
    const held = s.status === 'open' && s.holdExpiresAt && new Date(s.holdExpiresAt) > new Date() && Number(s.paid) === 0;
    return { ...s, payment: s.payment ? payment : null, canPay: Boolean(held && Number(s.depositDue) > 0) };
  };

  router.get('/studio-booking/:token', async (req, res) => {
    const t = await resolveToken(req);
    await sweep(req, t);
    res.json(view(await summaryOf(req, t)));
  });

  router.post('/studio-booking/:token/verify', writes, async (req, res) => {
    const t = await resolveToken(req);
    const s = await summaryOf(req, t);
    const p = s.payment;
    // Checked while pending, and after the hold ran out too: a guest who paid late is flagged for a refund.
    if (['pending', 'expired'].includes(p?.status)) {
      const result = await gateway().verify(p.reference, { gateway_data: p.gatewayData, amount_due: p.amount, currency: p.currency });
      if (!['pending', 'unknown', 'ongoing'].includes(result.status)) {
        await withContext(ctx(req, t), (c) => c.query('SELECT ch.apply_gateway_result($1, $2, $3, $4)',
          [p.reference, result.status, result.amount ?? 0, result.currency ?? 'NGN']));
      }
    }
    await sweep(req, t);
    res.json(view(await summaryOf(req, t)));
  });

  router.post('/studio-booking/:token/pay', writes, async (req, res) => {
    const t = await resolveToken(req);
    const { token } = req.params;
    await sweep(req, t);
    const s = view(await summaryOf(req, t));
    if (!s.canPay) throw badRequest('This booking has nothing to pay online. If your time ran out, please book again.');
    const raw = (await summaryOf(req, t)).payment;
    if (raw?.status === 'pending' && raw.url) return res.json({ paymentUrl: raw.url });
    const g = gateway();
    const reference = `POS-${crypto.randomBytes(12).toString('base64url')}`;
    const amount = Number((await withContext(ctx(req, t), (c) => c.query('SELECT ch.restart_online_payment($1, $2, $3, $4) AS a',
      [t.sale_id, reference, g.name, `/book/studio-booking/${token}`]))).rows[0].a);
    const email = (await withContext(ctx(req, t), (c) => c.query(
      'SELECT cu.email FROM studio_sale s JOIN customer cu ON cu.id = s.customer_id WHERE s.id = $1', [t.sale_id]))).rows[0]?.email;
    const { url } = await g.initialize({
      email: email ?? `online+${s.saleNumber.toLowerCase()}@example.com`, amount, reference,
      callbackUrl: `${publicBase(req)}/book/studio-booking/${token}`, metadata: { kind: 'content_haus_online', sale_number: s.saleNumber },
    });
    await withContext(ctx(req, t), (c) => c.query('SELECT ch.set_request_url($1, $2)', [reference, url]));
    res.json({ paymentUrl: url });
  });
}
