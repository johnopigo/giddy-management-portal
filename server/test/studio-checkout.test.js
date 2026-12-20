import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resetDatabase, signIn, closePools, ownerQuery, request, app, asUser } from './helpers.js';
import { config } from '../src/config.js';
import { hashToken } from '../src/auth/tokens.js';

let seed, owner, slug, unit, service, booths;
const guest = (n) => ({ fullName: `Studio guest ${n}`, phone: `0809555${String(n).padStart(4, '0')}`, email: `studio${n}@example.com` });
const post = (path, body) => request(app).post(`/api/public${path}`).set('x-requested-with', 'giddy').set('x-forwarded-for', `192.0.2.${Number(body?.guest?.phone.slice(-2) || 1)}`).send(body ?? {});
const get = (path) => request(app).get(`/api/public${path}`);
const start = (d, hour = 10) => { const t = new Date(Date.now() + d * 86400_000); return `${t.toISOString().slice(0, 10)}T${hour}:00:00+01:00`; };
const item = (booth, d, slots = 1) => ({ serviceId: service.id, resourceId: booth.id, startsAt: start(d), slots });
const checkout = (n, items) => post(`/${slug}/units/${unit}/studio-checkout`, { guest: guest(n), items });
const pay = async (b, outcome = 'success') => {
  const reference = b.paymentUrl.split('/').pop();
  assert.equal((await post(`/test-payments/${reference}`, { outcome })).status, 204);
  const r = await post(`/manage/${b.token}/verify`, { reference });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r;
};
const allocations = async (token) => (await ownerQuery(`SELECT i.*, a.status, a.hold_expires_at,
  coalesce((SELECT -sum(e.amount) FROM bill_entry e WHERE e.bill_id = b.id AND e.entry_type IN ('payment', 'refund')), 0) AS paid
  FROM online_booking o JOIN online_booking_item i ON i.online_booking_id = o.id JOIN appointment a ON a.id = i.appointment_id
  JOIN appointment_bill b ON b.appointment_id = a.id WHERE o.manage_token_hash = $1 ORDER BY a.id`, [hashToken(token)])).rows;

before(async () => {
  seed = await resetDatabase(); owner = await signIn('owner@test.local'); unit = seed.units.STUDIO;
  slug = (await ownerQuery('SELECT public_slug FROM tenant WHERE id = $1', [seed.tenantId])).rows[0].public_slug;
  await owner.put(`/api/org/business-units/${unit}/settings/online.enabled`, { value: true });
  const hours = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opens: '00:00', closes: '24:00' }));
  booths = [];
  for (const name of ['Booth A', 'Booth B', 'Booth C']) booths.push((await owner.post(`/api/bookings/${unit}/resources`, { kind: 'booth', name, hours })).body);
  service = (await owner.post(`/api/bookings/${unit}/services`, { code: 'HIRE', name: 'Studio hire', mode: 'slot', durationMin: 60, maxSlots: 4,
    price: 20000, onlineBookable: true, resources: booths.map((b) => ({ resourceId: b.id, role: 'booth' })) })).body;
});
after(closePools);

test('public studio services expose booth choices and exact prices for a selected booth', async () => {
  const s = (await get(`/${slug}/units/${unit}/services`)).body.services[0];
  assert.deepEqual(s.booths.map((b) => b.name), ['Booth A', 'Booth B', 'Booth C']);
  const date = start(2).slice(0, 10);
  const times = await get(`/${slug}/units/${unit}/availability?serviceId=${service.id}&resourceId=${booths[0].id}&date=${date}&slots=2`);
  assert.equal(times.status, 200); assert.ok(times.body.length);
  assert.equal(times.body[0].total, 47300, 'service charge and VAT included');
});

test('two separate booths at the same time share one full payment, allocated once to each bill', async () => {
  const r = await checkout(1, [item(booths[0], 3), item(booths[1], 3, 2)]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.amount, 70950);
  let lines = await allocations(r.body.token); assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => l.hold_expires_at));
  const summary = (await get(`/manage/${r.body.token}`)).body;
  assert.equal(summary.kind, 'studio_cart'); assert.deepEqual(summary.items.map((i) => i.boothName).sort(), ['Booth A', 'Booth B']);
  const reused = await post(`/manage/${r.body.token}/pay`); assert.equal(reused.body.paymentUrl, r.body.paymentUrl);
  assert.equal((await pay(r.body, 'failed')).body.paymentStatus, 'pending');
  assert.equal((await pay(r.body)).body.paymentStatus, 'paid');
  assert.equal((await pay(r.body)).body.paymentStatus, 'paid');
  lines = await allocations(r.body.token);
  assert.ok(lines.every((l) => !l.hold_expires_at && Number(l.paid) === Number(l.amount_due)));
  const count = await ownerQuery(`SELECT count(*)::int AS n FROM bill_entry WHERE entry_type = 'payment' AND reference = $1`, [r.body.paymentUrl.split('/').pop()]);
  assert.equal(count.rows[0].n, 2);
});

test('a taken second booth rolls back the entire checkout; no partial appointments remain', async () => {
  const taken = await checkout(2, [item(booths[1], 4)]); assert.equal(taken.status, 201);
  const before = Number((await ownerQuery('SELECT count(*) FROM appointment')).rows[0].count);
  const failed = await checkout(3, [item(booths[0], 4), item(booths[1], 4)]);
  assert.equal(failed.status, 409, JSON.stringify(failed.body));
  assert.equal(Number((await ownerQuery('SELECT count(*) FROM appointment')).rows[0].count), before);
});

test('the same booth cannot overlap itself, even twice inside one cart', async () => {
  const r = await checkout(4, [item(booths[0], 5), item(booths[0], 5)]); assert.equal(r.status, 409);
});

test('unpaid cancellation releases every booth; paid cancellation requests staff review', async () => {
  const b = (await checkout(5, [item(booths[0], 6), item(booths[1], 6)])).body;
  assert.equal((await post(`/manage/${b.token}/cancel`)).body.result, 'cancelled');
  assert.ok((await allocations(b.token)).every((l) => l.status === 'cancelled'));
  const paid = (await checkout(6, [item(booths[0], 6), item(booths[1], 6)])).body;
  await pay(paid);
  assert.equal((await post(`/manage/${paid.token}/cancel`)).body.result, 'requested');
  assert.ok((await allocations(paid.token)).every((l) => l.status === 'booked'));
});

test('an expired sibling releases all holds; late payment is recorded for refund and not allocated', async () => {
  const b = (await checkout(7, [item(booths[0], 7), item(booths[1], 7)])).body;
  const lines = await allocations(b.token);
  await ownerQuery("UPDATE appointment SET hold_expires_at = now() - interval '1 minute' WHERE id = $1", [lines[1].appointment_id]);
  assert.equal((await get(`/manage/${b.token}`)).body.paymentStatus, 'expired');
  assert.ok((await allocations(b.token)).every((l) => l.status === 'cancelled'));
  const late = await pay(b);
  assert.equal(late.body.paymentStatus, 'paid'); assert.equal(late.body.paymentNeedsReview, true);
  assert.ok((await allocations(b.token)).every((l) => Number(l.paid) === 0 && l.status === 'cancelled'));
});

test('payment verification itself detects expired holds, without waiting for the timer', async () => {
  const b = (await checkout(8, [item(booths[0], 8), item(booths[1], 8)])).body;
  const lines = await allocations(b.token);
  await ownerQuery("UPDATE appointment SET hold_expires_at = now() - interval '1 minute' WHERE id = $1", [lines[0].appointment_id]);
  const late = await pay(b); assert.equal(late.body.paymentNeedsReview, true);
  assert.ok((await allocations(b.token)).every((l) => Number(l.paid) === 0));
});

test('concurrent opposite-order carts have exactly one winner and no double booking', async () => {
  const results = await Promise.all([checkout(9, [item(booths[0], 9), item(booths[1], 9)]), checkout(10, [item(booths[1], 9), item(booths[0], 9)])]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
});

test('invalid, disabled, foreign-service and non-booth selections are rejected', async () => {
  assert.equal((await checkout(11, [])).status, 400);
  assert.equal((await checkout(11, Array(9).fill(item(booths[0], 10)))).status, 400);
  const room = (await owner.post(`/api/bookings/${unit}/resources`, { kind: 'room', name: 'Not a booth' })).body;
  assert.equal((await checkout(11, [item(room, 10)])).status, 404);
  assert.equal((await checkout(11, [{ ...item(booths[0], 10), slots: 5 }])).status, 400);
  await owner.patch(`/api/bookings/${unit}/resources/${booths[2].id}`, { isActive: false });
  assert.equal((await checkout(11, [item(booths[2], 10)])).status, 404);
  const body = (await get(`/${slug}/units/${unit}/services`)).body;
  assert.equal(body.services[0].booths.length, 2);
  assert.equal((await post(`/${slug}/units/${seed.units.APARTMENTS}/studio-checkout`, { guest: guest(11), items: [item(booths[0], 10)] })).status, 404);
});

test('payments off rolls back all booth holds, even when the service has a zero deposit setting', async () => {
  const before = Number((await ownerQuery('SELECT count(*) FROM appointment')).rows[0].count);
  config.paymentsTestMode = false;
  try { assert.equal((await checkout(12, [item(booths[0], 11), item(booths[1], 11)])).status, 503); }
  finally { config.paymentsTestMode = true; }
  assert.equal(Number((await ownerQuery('SELECT count(*) FROM appointment')).rows[0].count), before);
});

test('the checkout respects unpaid limits and app users cannot see another tenant’s items', async () => {
  const b = (await checkout(13, [item(booths[0], 12)])).body;
  assert.equal((await checkout(13, [item(booths[0], 13)])).status, 201);
  assert.equal((await checkout(13, [item(booths[0], 14)])).status, 429);
  const rows = await asUser(seed.users.owner, '00000000-0000-4000-8000-000000000001', 'SELECT * FROM online_booking_item');
  assert.equal(rows.rows.length, 0);
  const lines = await allocations(b.token); assert.equal(lines.length, 1);
});

test('checkout and payment activity retains the audit chain', async () => {
  assert.deepEqual((await owner.get('/api/audit/verify')).body, { intact: true, firstBrokenId: null });
});

test('signed payment webhooks reject incorrect amounts and allocate a combined payment exactly once', async () => {
  const b = (await checkout(14, [item(booths[0], 15), item(booths[1], 15, 2)])).body;
  const reference = b.paymentUrl.split('/').pop();
  const send = (amount) => {
    const raw = JSON.stringify({ event: 'charge.success', data: { reference, status: 'success', amount, currency: 'NGN' } });
    return request(app).post('/api/public/paystack/webhook').set('content-type', 'application/json')
      .set('x-paystack-signature', crypto.createHmac('sha512', 'sk_test_studio_webhook').update(raw).digest('hex')).send(raw);
  };
  config.paystackSecretKey = 'sk_test_studio_webhook';
  try {
    assert.equal((await send(100)).status, 200);
    assert.ok((await allocations(b.token)).every((i) => Number(i.paid) === 0));
    assert.equal((await send(b.amount * 100)).status, 200);
    assert.equal((await send(b.amount * 100)).status, 200);
    assert.ok((await allocations(b.token)).every((i) => Number(i.paid) === Number(i.amount_due)));
    assert.equal((await get(`/manage/${b.token}`)).body.paymentStatus, 'paid');
  } finally { config.paystackSecretKey = ''; }
});

test('separate services and times can be paid together; exact server prices override client amounts', async () => {
  const other = (await owner.post(`/api/bookings/${unit}/services`, { code: 'VIDEO', name: 'Video session', mode: 'slot', durationMin: 30,
    maxSlots: 2, price: 15000, onlineBookable: true, resources: [{ resourceId: booths[1].id, role: 'recording' }] })).body;
  const r = await checkout(15, [item(booths[0], 16), { ...item(booths[1], 17), serviceId: other.id, amount: 0 }]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.amount, 41387.5);
  assert.equal((await pay(r.body)).body.items.length, 2);
});

test('a temporary payment-provider failure returns the private link so payment can be retried', async () => {
  const originalFetch = globalThis.fetch;
  config.paystackSecretKey = 'sk_test_provider_down';
  globalThis.fetch = async () => ({ ok: false, json: async () => ({ status: false }) });
  let b;
  try {
    const r = await checkout(16, [item(booths[0], 18), item(booths[1], 18)]);
    assert.equal(r.status, 201, JSON.stringify(r.body)); b = r.body;
    assert.equal(b.paymentUrl, null); assert.ok(b.token);
    assert.equal((await get(`/manage/${b.token}`)).body.canPay, true);
  } finally { globalThis.fetch = originalFetch; config.paystackSecretKey = ''; }
  const retry = await post(`/manage/${b.token}/pay`);
  assert.equal(retry.status, 200); assert.ok(retry.body.paymentUrl);
  assert.equal((await pay({ ...b, paymentUrl: retry.body.paymentUrl })).body.paymentStatus, 'paid');
});

test('zero-price booth sessions need no gateway and still share one manageable checkout', async () => {
  const free = (await owner.post(`/api/bookings/${unit}/services`, { code: 'FREE', name: 'Complimentary session', mode: 'slot', durationMin: 60,
    maxSlots: 1, price: 0, onlineBookable: true, resources: booths.slice(0, 2).map((b) => ({ resourceId: b.id, role: 'booth' })) })).body;
  config.paymentsTestMode = false;
  try {
    const r = await checkout(17, [0, 1].map((n) => ({ ...item(booths[n], 19), serviceId: free.id })));
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.amount, 0); assert.equal(r.body.paymentUrl, null);
    const m = (await get(`/manage/${r.body.token}`)).body;
    assert.equal(m.paymentStatus, 'not_needed'); assert.equal(m.items.length, 2);
    assert.equal((await post(`/manage/${r.body.token}/cancel`)).body.result, 'cancelled');
  } finally { config.paymentsTestMode = true; }
});
