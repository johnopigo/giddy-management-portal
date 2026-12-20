import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { parse } from '../lib/validate.js';
import { notFound } from '../lib/errors.js';
import { withContext } from '../db/context.js';
import { config } from '../config.js';

// ---------------------------------------------------------------------------------------------
// The ORÄ Content Haus chat page (/chat). Social media ads link here with ?from=<platform>. The
// page shows the studio and a button that opens WhatsApp with the studio's number and a message
// naming the platform; staff agree the details there and send the booking page link. Each tap on
// the button is counted per day and per platform (a count only: nothing about the person is kept).
// ---------------------------------------------------------------------------------------------

/** The platforms an ad link can name. Anything else counts as "other"; no ?from= counts as "direct". */
export const CHAT_SOURCES = ['tiktok', 'facebook', 'instagram', 'youtube', 'snapchat', 'x', 'google', 'whatsapp', 'other', 'direct'];
export const chatSource = (from) => {
  const v = String(from ?? '').trim().toLowerCase();
  if (!v) return 'direct';
  if (v === 'twitter') return 'x';
  if (v === 'fb') return 'facebook';
  if (v === 'ig') return 'instagram';
  return CHAT_SOURCES.includes(v) ? v : 'other';
};

/** A WhatsApp number as wa.me wants it: country code and digits only (Nigerian 0… numbers get 234). */
export const waDigits = (number) => {
  let d = String(number ?? '').replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = `234${d.slice(1)}`;
  return d.length >= 10 && d.length <= 15 ? d : null;
};

const unitQuery = z.object({ unitId: z.uuid().optional() });
const tapSchema = z.object({ unitId: z.uuid(), from: z.string().max(40).nullish() });

/** Registers the chat routes on the public router. `h` holds the shared public-page helpers. */
export function chatRoutes(router, h) {
  const { resolveSlug, ctx, setting } = h;
  // Taps have their own small allowance, so they never eat into the booking requests' one.
  const taps = rateLimit({ windowMs: 60_000, limit: config.isTest ? 100_000 : 10, standardHeaders: 'draft-8', legacyHeaders: false });

  // The studio the chat page is for: on in the portal. Online booking need not be open to chat.
  const chatUnit = async (c, unitId) => {
    const r = (await c.query(
      `SELECT bu.id, bu.name,
              coalesce((SELECT value FROM business_unit_setting WHERE business_unit_id = bu.id AND key = 'online.enabled') = 'true'::jsonb, false) AS booking_open
         FROM business_unit bu
        WHERE bu.tenant_id = sec.current_tenant_id() AND bu.is_active AND bu.unit_type = 'content_studio'
          AND ($1::uuid IS NULL OR bu.id = $1)
          AND EXISTS (SELECT 1 FROM portal_unit_visibility pv WHERE pv.business_unit_id = bu.id AND pv.visible)
        ORDER BY bu.name LIMIT 1`, [unitId ?? null])).rows[0];
    if (!r) throw notFound('The studio is not taking messages here at the moment.');
    return r;
  };

  router.get('/:slug/chat', async (req, res) => {
    const t = await resolveSlug(req);
    const q = parse(unitQuery, req.query);
    res.json(await withContext(ctx(req, t), async (c) => {
      const unit = await chatUnit(c, q.unitId);
      return {
        name: t.tenant_name,
        unit: { id: unit.id, name: unit.name },
        whatsapp: waDigits(await setting(c, unit.id, 'chat.whatsapp', null)),
        bookingOpen: unit.booking_open,
        hours: (await c.query(
          `SELECT to_char(min(h.opens), 'HH24:MI') AS opens, to_char(max(h.closes), 'HH24:MI') AS closes
             FROM resource_hours h
            WHERE h.resource_id IN (SELECT sr.resource_id FROM service_resource sr JOIN bookable_service s ON s.id = sr.service_id
                                     WHERE s.business_unit_id = $1 AND s.sales_background AND s.is_active)`,
          [unit.id])).rows[0],
      };
    }));
  });

  router.post('/:slug/chat/tap', taps, async (req, res) => {
    const t = await resolveSlug(req);
    const b = parse(tapSchema, req.body);
    await withContext(ctx(req, t), async (c) => {
      const unit = await chatUnit(c, b.unitId);
      await c.query('SELECT web.chat_tap($1, $2)', [unit.id, chatSource(b.from)]);
    });
    res.status(204).end();
  });
}
