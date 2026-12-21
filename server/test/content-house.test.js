// ORÄ Content Haus sales: the pricelist (managers only), the desk point of sale (backgrounds by the hour,
// several customers at once, a 5% multi-background package, extras), payments by cash, transfer, bank POS
// and Paystack (link / QR), refunds approved by a manager or supervisor up to 50% of what was paid (more
// needs the System Owner), the daily report, and the ₦200 Spa test treatment.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { resetDatabase, signIn, closePools, staffMember, ownerQuery, request, app } from './helpers.js';
import { config } from '../src/config.js';

let seed, owner, desk, supervisor, manager, attendant, slug;
let bgs, extras, multi, ada, kola;
const U = () => `/api/content-house/${seed.units.STUDIO}`;
const day = (o) => { const d = new Date(Date.now() + 3600_000); d.setUTCDate(d.getUTCDate() + o); return d.toISOString().slice(0, 10); };
const at = (date, hhmm) => `${date}T${hhmm}:00+01:00`;
const D = day(3);
const pub = {
  get: (url) => request(app).get(`/api/public${url}`),
  post: (url, body) => request(app).post(`/api/public${url}`).set('x-requested-with', 'ora').send(body ?? {}),
};
const tb = async () => Object.fromEntries((await owner.get(`/api/finance/${seed.units.STUDIO}/trial-balance`)).body
  .map((a) => [a.code, Number(a.balance)]));
const sale = async (id, api = desk.api) => (await api.get(`${U()}/sales/${id}`)).body;
const sell = (body, api = desk.api) => api.post(`${U()}/sales`, { customerId: ada.id, ...body });
const bg = (name) => bgs.find((b) => b.name === name);
const extra = (code) => extras.find((x) => x.code === code);

before(async () => {
  seed = await resetDatabase();
  await ownerQuery('SELECT ch.seed_pricelist($1), ch.seed_spa_test($2)', [seed.units.STUDIO, seed.units.SPA]);
  owner = await signIn('owner@test.local');
  desk = await staffMember(owner, { email: 'ch-desk@test.local', role: 'FRONT_DESK', businessUnitId: seed.units.STUDIO });
  supervisor = await staffMember(owner, { email: 'ch-super@test.local', role: 'SUPERVISOR', businessUnitId: seed.units.STUDIO });
  manager = await staffMember(owner, { email: 'ch-manager@test.local', role: 'UNIT_MANAGER', businessUnitId: seed.units.STUDIO });
  attendant = await staffMember(owner, { email: 'ch-staff@test.local', role: 'STAFF', businessUnitId: seed.units.STUDIO });
  ada = (await desk.api.post('/api/customers', { fullName: 'Ada Creates', phone: '08031110001' })).body;
  kola = (await desk.api.post('/api/customers', { fullName: 'Kola Podcast', phone: '08031110002', email: 'kola@example.com' })).body;
  slug = (await ownerQuery('SELECT public_slug FROM tenant WHERE id = $1', [seed.tenantId])).rows[0].public_slug;
});
after(closePools);

test('the pricelist: the real sets at their promo prices, extras and the 5% package; only managers change it', async () => {
  const p = (await desk.api.get(`${U()}/pricelist`)).body;
  bgs = p.backgrounds;
  extras = p.extras;
  multi = p.packages.find((x) => x.code === 'MULTI');
  assert.deepEqual(bgs.map((b) => [b.name, Number(b.price)]), [
    ['The Russet', 25000], ['The Moss', 20000], ['Dusk', 25000], ['Halo', 20000], ['The Ivory', 20000], ['The Nook', 20000],
    ['Flip', 15000], ['Flip II', 15000], ['Flip & Flip II', 25000], ['Backdrop', 20000],
    ['Christmas Shoot · Individual', 30000], ['Christmas Shoot · Group (up to 5)', 40000], ['Full House', 135000]]);
  assert.ok(bgs.every((b) => b.price_confirmed && b.online_bookable && b.photo_url), 'confirmed, on the public page, with a photo');
  assert.equal(p.settings.promoUntil, '2026-12-31');
  assert.equal(p.settings.depositPct, 75);
  assert.equal(Number(multi.discount_pct), 5);
  assert.equal(Number(extra('TEST200').price), 200);
  assert.ok(extra('TEST200').is_test);
  assert.equal(p.unit.can_edit, false, 'the desk reads the pricelist but cannot change it');

  assert.equal((await desk.api.patch(`${U()}/backgrounds/${bg('The Nook').service_id}`, { price: 1 })).status, 404, 'row-level security hides it from writers without CFG');
  assert.equal((await desk.api.put(`${U()}/settings`, { vatPct: 7.5 })).status, 403);

  // The test tenant starts with 7.5% VAT and 10% service on every unit; ORA is not VAT-registered.
  assert.equal((await manager.api.put(`${U()}/settings`, { vatPct: 0, receiptFooter: 'Thank you!' })).status, 204);
  assert.equal((await manager.api.patch(`${U()}/backgrounds/${bg('The Nook').service_id}`, { price: 18000 })).status, 204);
  const added = await manager.api.post(`${U()}/backgrounds`, { code: 'BG7', name: 'Rooftop Garden', price: 30000 });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.equal((await manager.api.patch(`${U()}/backgrounds/${added.body.serviceId}`, { isActive: false })).status, 204);
  assert.equal((await manager.api.post(`${U()}/extras`, { code: 'DRONE', name: 'Drone shot', price: 25000 })).status, 201);

  const q = (await manager.api.get(`${U()}/pricelist`)).body;
  bgs = q.backgrounds.filter((b) => b.is_active);
  extras = q.extras;
  assert.equal(Number(bg('The Nook').price), 18000);
  assert.equal(bg('The Nook').price_confirmed, true, 'saving a price confirms it');
  assert.equal(q.backgrounds.length, 14);
  assert.equal(q.settings.vatPct, 0);
  const board = (await desk.api.get(`${U()}/board?date=${D}`)).body;
  assert.equal(board.backgrounds.length, 9, 'a switched-off background is not sold; Flip and Flip II are one row and Christmas Shoot is one row');
  assert.equal(board.backgrounds.filter((b) => b.name === 'Flip & Flip II').length, 1);
  assert.equal(board.backgrounds.filter((b) => b.name === 'Christmas Shoot').length, 1);
  assert.ok(board.backgrounds.every((b) => b.hours.length === 1 && b.hours[0].opens === '09:00' && b.hours[0].closes === '18:00'), 'sessions run 9am to 6pm');
});

let single;
test('a single-background sale with an extra, paid in cash, books the hours and gives a numbered receipt', async () => {
  const r = await sell({
    backgrounds: [{ serviceId: bg('The Ivory').service_id, startsAt: at(D, '10:00'), hours: 2 }],
    extras: [{ extraId: extra('LIGHT').id, qty: 2 }],
    payments: [{ method: 'cash', amount: 50000 }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  single = r.body.id;
  const s = await sale(single);
  assert.match(s.sale_number, /^SAL-STUDIO-\d{6}$/);
  assert.equal(Number(s.total), 2 * 20000 + 2 * 5000);
  assert.equal(Number(s.vat_amount), 0);
  assert.equal(s.status, 'paid');
  assert.equal(s.lines.length, 2);
  assert.ok(s.lines[0].booking_ref, 'the background line is a real booking');
  const board = (await desk.api.get(`${U()}/board?date=${D}`)).body;
  const white = board.backgrounds.find((b) => b.name === 'The Ivory');
  assert.equal(white.bookings.length, 1);
  assert.equal(white.bookings[0].saleNumber, s.sale_number);
});

let pkg;
test('a multi-background package holds several backgrounds for the same hours at 5% off', async () => {
  const names = ['The Nook', 'Dusk', 'Halo'];
  const wrongTimes = await sell({
    packageId: multi.id,
    backgrounds: [{ serviceId: bg('The Nook').service_id, startsAt: at(D, '12:00'), hours: 2 },
      { serviceId: bg('Dusk').service_id, startsAt: at(D, '14:00'), hours: 2 }],
  });
  assert.equal(wrongTimes.status, 400);
  assert.match(wrongTimes.body.error, /same hours/);
  const one = await sell({ packageId: multi.id, backgrounds: [{ serviceId: bg('The Nook').service_id, startsAt: at(D, '12:00'), hours: 2 }] });
  assert.equal(one.status, 400);
  assert.match(one.body.error, /at least 2/);

  const r = await sell({
    customerId: kola.id, packageId: multi.id, source: 'phone',
    backgrounds: names.map((n) => ({ serviceId: bg(n).service_id, startsAt: at(D, '12:00'), hours: 2 })),
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  pkg = r.body.id;
  const s = await sale(pkg);
  const list = (18000 + 25000 + 20000) * 2;
  assert.equal(Number(s.background_total), list);
  assert.equal(Number(s.discount_amount), list * 0.05);
  assert.equal(Number(s.total), list * 0.95);
  assert.equal(s.status, 'open');
  assert.equal(Number(s.balance_due), list * 0.95);
  assert.equal(s.lines.filter((l) => l.line_type === 'background').length, 3);
});

test('different customers use different backgrounds at the same time; one background is never sold twice', async () => {
  const other = await sell({ backgrounds: [{ serviceId: bg('The Moss').service_id, startsAt: at(D, '12:00'), hours: 1 }] });
  assert.equal(other.status, 201, 'The Moss is free while Kola holds three others');

  const before = (await desk.api.get(`${U()}/sales`)).body.length;
  const clash = await sell({
    packageId: multi.id,
    backgrounds: [{ serviceId: bg('The Russet').service_id, startsAt: at(D, '13:00'), hours: 1 },
      { serviceId: bg('The Nook').service_id, startsAt: at(D, '13:00'), hours: 1 }],
  });
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /The Nook/);
  assert.equal((await desk.api.get(`${U()}/sales`)).body.length, before, 'all or nothing: The Russet was not booked either');
  const board = (await desk.api.get(`${U()}/board?date=${D}`)).body;
  assert.equal(board.backgrounds.find((b) => b.name === 'The Russet').bookings.length, 0);
});

test('payments: never more than is owed; a bank POS card payment needs the slip reference', async () => {
  const s = await sale(pkg);
  const due = Number(s.balance_due);
  const over = await desk.api.post(`${U()}/sales/${pkg}/payments`, { method: 'transfer', amount: due + 1 });
  assert.equal(over.status, 400);
  const noSlip = await desk.api.post(`${U()}/sales/${pkg}/payments`, { method: 'card', amount: 10000 });
  assert.equal(noSlip.status, 400);
  assert.match(noSlip.body.error, /slip reference/);
  assert.equal((await desk.api.post(`${U()}/sales/${pkg}/payments`, { method: 'card', amount: 50000, reference: 'POS-SLIP-0042' })).status, 201);
  assert.equal((await desk.api.post(`${U()}/sales/${pkg}/payments`, { method: 'transfer', amount: due - 50000, reference: 'GTB 123' })).status, 201);
  assert.equal((await sale(pkg)).status, 'paid');
});

test('a sold background is paid, cancelled and extended through its sale, not its appointment bill', async () => {
  const s = await sale(single);
  const apptId = s.lines.find((l) => l.line_type === 'background').appointment_id;
  const B = `/api/bookings/${seed.units.STUDIO}/appointments/${apptId}`;
  const a = (await desk.api.get(B)).body;
  assert.equal(a.sale_number, s.sale_number);
  assert.equal(Number(a.deposit_due), 0);
  const pay = await desk.api.post(`${B}/bill`, { kind: 'payment', method: 'cash', amount: 100 });
  assert.equal(pay.status, 400);
  assert.match(pay.body.error, /sold on SAL-STUDIO/);
  const cancel = await desk.api.post(`${B}/cancel`, { reason: 'Changed mind' });
  assert.equal(cancel.status, 400);
  assert.match(cancel.body.error, /on its sale/);
  assert.equal((await desk.api.post(`${B}/extend`, { slots: 1 })).status, 400);
  assert.equal((await desk.api.post(`${B}/reschedule`, { startsAt: at(D, '15:00'), slots: 3 })).status, 400, 'its length stays');
  assert.equal((await desk.api.post(`${B}/reschedule`, { startsAt: at(D, '15:00') })).status, 204, 'but it can be moved');
});

test('refunds: the desk asks; a supervisor approves up to 50% of what was paid; more needs the System Owner', async () => {
  const s = await sale(pkg);
  const paid = Number(s.paid);
  const forty = Math.round(paid * 0.4 * 100) / 100;
  const twenty = Math.round(paid * 0.2 * 100) / 100;

  const r1 = await desk.api.post(`${U()}/sales/${pkg}/refunds`, { amount: forty, method: 'transfer', reason: 'One background not used' });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  for (const approver of [supervisor.api, manager.api, owner]) {
    assert.ok((await approver.get('/api/notifications')).body.items.some((n) => n.title === 'Refund waiting for approval'), 'approvers are told');
  }
  assert.ok(!(await attendant.api.get('/api/notifications')).body.items.some((n) => n.title === 'Refund waiting for approval'));
  assert.equal((await desk.api.post(`${U()}/refunds/${r1.body.id}/decide`, { approve: true })).status, 403, 'the desk cannot approve');
  assert.equal((await supervisor.api.post(`${U()}/refunds/${r1.body.id}/decide`, { approve: true, note: 'Checked with client' })).status, 204);

  const tooMuch = await desk.api.post(`${U()}/sales/${pkg}/refunds`, { amount: paid, method: 'cash', reason: 'Everything' });
  assert.equal(tooMuch.status, 400, 'never more than is left to refund');

  const r2 = await desk.api.post(`${U()}/sales/${pkg}/refunds`, { amount: twenty, method: 'cash', reason: 'Lighting failed' });
  assert.equal(r2.status, 201);
  const capped = await supervisor.api.post(`${U()}/refunds/${r2.body.id}/decide`, { approve: true });
  assert.equal(capped.status, 403);
  assert.match(capped.body.error, /60% of what was paid; above 50% only the System Owner/);
  assert.equal((await manager.api.post(`${U()}/refunds/${r2.body.id}/decide`, { approve: true })).status, 403, 'a manager is capped too');
  assert.equal((await owner.post(`${U()}/refunds/${r2.body.id}/decide`, { approve: true, note: 'Owner approved' })).status, 204);

  const after = await sale(pkg);
  assert.equal(Number(after.refunded), forty + twenty);
  assert.deepEqual(after.refunds.map((r) => [r.status, r.decided_by_name]), [['approved', 'ch-super'], ['approved', 'Owner']]);
  assert.deepEqual(after.refunds.map((r) => Number(r.pct_of_paid)), [40, 60]);
  assert.ok(after.lines.filter((l) => l.line_type === 'background').every((l) => l.appointment_status === 'booked'), 'bookings stay unless released');
});

test('nobody but the System Owner approves their own refund; a rejection needs a reason', async () => {
  const r = await supervisor.api.post(`${U()}/sales/${single}/refunds`, { amount: 5000, method: 'cash', reason: 'Late start' });
  assert.equal(r.status, 201);
  const own = await supervisor.api.post(`${U()}/refunds/${r.body.id}/decide`, { approve: true });
  assert.equal(own.status, 403);
  assert.match(own.body.error, /someone else/);
  assert.equal((await manager.api.post(`${U()}/refunds/${r.body.id}/decide`, { approve: false })).status, 400);
  assert.equal((await manager.api.post(`${U()}/refunds/${r.body.id}/decide`, { approve: false, note: 'Start was on time' })).status, 204);
  assert.equal((await sale(single)).refunds[0].status, 'rejected');
  assert.ok((await supervisor.api.get('/api/notifications')).body.items.some((n) => n.title === 'Refund rejected'));
});

test('a refund can release the bookings: the sale is cancelled and the backgrounds are free again', async () => {
  const r = await sell({
    backgrounds: [{ serviceId: bg('The Russet').service_id, startsAt: at(D, '15:00'), hours: 2 }],
    payments: [{ method: 'cash', amount: 20000 }],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const ref = await desk.api.post(`${U()}/sales/${r.body.id}/refunds`, { amount: 10000, method: 'cash', reason: 'Client sick', releaseBookings: true });
  assert.equal((await supervisor.api.post(`${U()}/refunds/${ref.body.id}/decide`, { approve: true })).status, 204);
  const s = await sale(r.body.id);
  assert.equal(s.status, 'cancelled');
  assert.equal(s.lines[0].appointment_status, 'cancelled');
  assert.equal(Number(s.written_off), 30000, 'the unpaid part is written off');
  assert.equal(Number(s.paid) - Number(s.refunded), 10000, 'half the deposit kept');
  const again = await sell({ customerId: kola.id, backgrounds: [{ serviceId: bg('The Russet').service_id, startsAt: at(D, '15:00'), hours: 1 }] });
  assert.equal(again.status, 201, 'the time is free again');
});

test('cancelling a sale: unpaid is simple; money paid needs a refund or is kept as a fee', async () => {
  const unpaid = (await sell({ backgrounds: [{ serviceId: bg('Dusk').service_id, startsAt: at(D, '15:00'), hours: 1 }] })).body.id;
  assert.equal((await desk.api.post(`${U()}/sales/${unpaid}/cancel`, { reason: 'No show on the phone' })).status, 204);
  assert.equal((await sale(unpaid)).status, 'cancelled');

  const paid = (await sell({ backgrounds: [{ serviceId: bg('Dusk').service_id, startsAt: at(D, '16:00'), hours: 1 }],
    payments: [{ method: 'cash', amount: 5000 }] })).body.id;
  const refuse = await desk.api.post(`${U()}/sales/${paid}/cancel`, { reason: 'Changed plans' });
  assert.equal(refuse.status, 400);
  assert.match(refuse.body.error, /request a refund/);
  assert.equal((await desk.api.post(`${U()}/sales/${paid}/cancel`, { reason: 'Late cancellation', keepPaid: true })).status, 204);
  const s = await sale(paid);
  assert.equal(s.status, 'cancelled');
  assert.equal(Number(s.written_off), 20000);
});

test('Paystack at the desk: a payment page for the balance, confirmed by the gateway and never applied twice', async () => {
  const r = await sell({ customerId: kola.id, extras: [{ extraId: extra('TEST200').id, qty: 1 }] });
  assert.equal(r.status, 201, 'an extras-only sale (the ₦200 test item)');
  const p = await desk.api.post(`${U()}/sales/${r.body.id}/paystack`, {});
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal(p.body.amount, 200);
  assert.match(p.body.reference, /^POS-/);
  assert.match(p.body.url, new RegExp(`/book/pay/${p.body.reference}$`), 'the test gateway in tests');

  // The customer's phone: the public page shows the amount and sale number only.
  const view = (await pub.get(`/pos-payments/${p.body.reference}`)).body;
  assert.deepEqual(Object.keys(view).sort(), ['amount', 'currency', 'saleNumber', 'status', 'unitName']);
  const t = (await pub.get(`/test-payments/${p.body.reference}`)).body;
  assert.equal(t.return_url, `/book/pos-paid/${p.body.reference}`);
  assert.equal((await desk.api.post(`${U()}/sales/${r.body.id}/paystack/${p.body.reference}/check`)).body.status, 'pending');
  assert.equal((await pub.post(`/test-payments/${p.body.reference}`, { outcome: 'success' })).status, 204);
  assert.equal((await pub.post(`/pos-payments/${p.body.reference}/verify`)).body.status, 'paid');
  assert.equal((await desk.api.post(`${U()}/sales/${r.body.id}/paystack/${p.body.reference}/check`)).body.status, 'paid');
  const s = await sale(r.body.id);
  assert.equal(s.status, 'paid');
  assert.deepEqual(s.entries.map((e) => [e.entry_type, e.channel, Number(e.amount)]), [['payment', 'paystack', 200]]);
  assert.equal((await desk.api.post(`${U()}/sales/${r.body.id}/paystack`, {})).status, 400, 'nothing left to pay');
});

test('the Paystack webhook pays a desk sale when correctly signed, and only once', async () => {
  const r = await sell({ extras: [{ extraId: extra('EDIT').id, qty: 1 }] });
  const p = (await desk.api.post(`${U()}/sales/${r.body.id}/paystack`, {})).body;
  const send = (amount, key) => {
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: p.reference, status: 'success', amount: amount * 100, currency: 'NGN' } });
    const sig = crypto.createHmac('sha512', key).update(raw).digest('hex');
    return request(app).post('/api/public/paystack/webhook').set('content-type', 'application/json').set('x-paystack-signature', sig).send(raw);
  };
  config.paystackSecretKey = 'sk_test_webhook';
  try {
    assert.equal((await send(10000, 'wrong')).status, 401);
    assert.equal((await sale(r.body.id)).status, 'open');
    assert.equal((await send(10000, 'sk_test_webhook')).status, 200);
    assert.equal((await send(10000, 'sk_test_webhook')).status, 200, 'Paystack may send it again');
  } finally {
    config.paystackSecretKey = '';
  }
  const s = await sale(r.body.id);
  assert.equal(s.status, 'paid');
  assert.equal(s.entries.length, 1);
});

test('the daily report: sales, discounts, takings by method, refunds and who took what', async () => {
  const rep = (await desk.api.get(`${U()}/report?date=${new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' })}`)).body;
  assert.ok(rep.totals.sales >= 6);
  assert.ok(Number(rep.totals.discounts) > 0);
  const m = (t, method, channel) => Number(rep.byMethod.find((x) => x.entry_type === t && x.method === method && x.channel === channel)?.amount ?? 0);
  assert.equal(m('payment', 'card', 'paystack'), 10200);
  assert.equal(m('payment', 'card', 'bank_pos'), 50000);
  assert.ok(m('refund', 'cash', 'desk') > 0 && m('refund', 'transfer', 'desk') > 0);
  assert.equal(rep.totals.net, rep.totals.collected - rep.totals.refunded);
  assert.ok(rep.byBackground.some((b) => b.name === 'The Nook'));
  assert.ok(rep.byStaff.length >= 2);
  const dash = (await desk.api.get(`${U()}/dashboard?date=${D}`)).body;
  assert.ok(dash.bookedHours > 0);
  assert.equal(dash.week.length, 7);
});

test('the books balance: client ledger is what is still owed, revenue is net of discounts and refunds', async () => {
  const b = await tb();
  const sales = (await owner.get(`${U()}/sales`)).body;
  const owed = sales.filter((s) => s.status === 'open').reduce((t, s) => t + Number(s.balance_due), 0);
  assert.equal(b['1100'], owed);
  const collected = sales.reduce((t, s) => t + Number(s.paid) - Number(s.refunded), 0);
  assert.equal(b['1000'] + b['1010'] + b['1020'], collected);
  assert.equal(b['2100'] ?? 0, 0, 'no VAT');
  assert.equal(-b['4300'], collected + owed);
});

test('staff without finance access see no sales; the audit chain is intact', async () => {
  assert.equal((await attendant.api.get(`${U()}/sales`)).body.length, 0);
  assert.equal((await attendant.api.post(`${U()}/sales`, { customerId: ada.id, extras: [{ extraId: extra('EDIT').id }] })).status, 404);
  assert.equal((await manager.api.post(`${U()}/sales`, { customerId: ada.id, extras: [{ extraId: extra('EDIT').id }] })).status, 403,
    'a manager reads finance but does not sell');
  assert.deepEqual((await owner.get('/api/audit/verify')).body, { intact: true, firstBrokenId: null });
});

test('the Spa ₦200 test treatment: 15 minutes, paid in full online, flagged as a test', async () => {
  const setup = (await signIn('partner@test.local'));
  const svc = (await setup.get(`/api/bookings/${seed.units.SPA}/setup`)).body.services.find((s) => s.code === 'TEST200');
  assert.equal(Number(svc.price), 200);
  assert.equal(svc.duration_min, 15);
  assert.equal(Number(svc.deposit_pct), 100);
  assert.equal(svc.online_bookable, true);
  assert.match(svc.name, /^TEST/);
  assert.ok((await setup.put(`/api/org/business-units/${seed.units.SPA}/settings/online.enabled`, { value: true })).ok);
  const list = (await pub.get(`/${slug}/units/${seed.units.SPA}/services`)).body.services;
  assert.ok(list.some((s) => s.name === svc.name));
  const times = (await pub.get(`/${slug}/units/${seed.units.SPA}/availability?serviceId=${svc.id}&date=${day(2)}`)).body;
  const b = await pub.post(`/${slug}/units/${seed.units.SPA}/appointments`, {
    serviceId: svc.id, startsAt: times[4].starts_at, guest: { fullName: 'Johnson Test', phone: '08030000200', email: 'test200@example.com' },
  });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal(b.body.amount, 200, 'the full ₦200 is paid online');
});
