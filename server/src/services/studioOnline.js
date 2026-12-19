import { withContext } from '../db/context.js';
import { gateway, gatewayName } from '../payments/gateway.js';

/**
 * Releases ORÄ Content Haus online bookings whose 75% deposit was not paid in time. Runs as the
 * tenant's "Online booking" system account. A payment page still open for a booking about to be
 * released is checked with the gateway first, so a guest who paid at the last minute keeps the slot.
 */
export async function sweepStudioHolds(tenantId, agentId, meta = {}) {
  if (!tenantId) return;
  let agent = agentId;
  if (!agent) agent = (await withContext({}, (c) => c.query('SELECT web.agent($1) AS id', [tenantId]))).rows[0]?.id;
  if (!agent) return;
  const as = { userId: agent, tenantId, correlationId: meta.correlationId, ip: meta.ip };
  if (gatewayName() !== 'none') {
    const open = (await withContext(as, (c) => c.query('SELECT * FROM ch.expiring_online_payments()'))).rows;
    for (const q of open) {
      try {
        const result = await gateway().verify(q.reference, { gateway_data: q.gateway_data, amount_due: q.amount, currency: q.currency });
        if (result.status === 'success') {
          await withContext(as, (c) => c.query('SELECT ch.apply_gateway_result($1, $2, $3, $4)',
            [q.reference, result.status, result.amount ?? 0, result.currency ?? 'NGN']));
        }
      } catch (err) {
        console.error('studio hold check', err.message);
      }
    }
  }
  await withContext(as, (c) => c.query('SELECT ch.expire_online_sales()'));
}

/** Same, never failing the request that triggered it. */
export const sweepQuietly = (tenantId, agentId, meta) =>
  sweepStudioHolds(tenantId, agentId, meta).catch((err) => console.error('studio hold sweep', err.message));
