// The ORÄ Content Haus public booking page: the real sets at their promo prices, 60-minute sessions
// from 9am to 6pm, several sessions and sets in one booking, Flip and Flip II (one side or both,
// never two customers in the same hour), a 75% deposit through Paystack, the balance at the studio's point of
// sale, unpaid holds released, and limits on unpaid bookings.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { resetDatabase, signIn, closePools, staffMember, ownerQuery, request, app } from './helpers.js';

let seed, owner, desk, manager, slug, site;
const U = () => `/api/content-house/${seed.units.STUDIO}`;
const day = (o) => { const d = new Date(Date.now() + 3600_000); d.setUTCDate(d.getUTCDate() + o); return d.toISOString().slice(0, 10); };
const at = (date, hhmm) => `${date}T${hhmm}:00+01:00`;
const D = day(4);
const pub = {
  get: (url) => request(app).get(`/api/public${url}`),
  post: (url, body) => request(app).post(`/api/public${url}`).set('x-requested-with', 'ora').send(body ?? {}),
};
const set = (name) => site.sets.find((s) => s.name === name);
const svc = (name, label) => (label ? set(name).options.find((o) => o.label === label) : set(name).options[0]).serviceId;
let n = 0;
const guest = () => { n += 1; return { fullName: `Guest ${n}`, phone: `0803555${String(n).padStart(4, '0')}`, email: `guest${n}@example.com` }; };
const book = (items, g = guest()) => pub.post(`/${slug}/studio/bookings`, { items, guest: g });
const pay = async (booking, outcome = 'success') => {
  const reference = decodeURIComponent(booking.paymentUrl.split('/book/pay/')[1]);
  assert.equal((await pub.post(`/test-payments/${reference}`, { outcome })).status, 204);
  return (await pub.post(`/studio-booking/${booking.token}/verify`)).body;
};

before(async () => {
  seed = await resetDatabase();
  await ownerQuery('SELECT ch.seed_pricelist($1)', [seed.units.STUDIO]);
  // Supertest calls all come from one address: allow more open holds per guest than the default 2.
  await ownerQuery(`UPDATE business_unit_setting SET value = '50' WHERE business_unit_id = $1 AND key = 'online.max_open_per_guest'`, [seed.units.STUDIO]);
  owner = await signIn('owner@test.local');
  desk = await staffMember(owner, { email: 'chb-desk@test.local', role: 'FRONT_DESK', businessUnitId: seed.units.STUDIO });
  manager = await staffMember(owner, { email: 'chb-manager@test.local', role: 'UNIT_MANAGER', businessUnitId: seed.units.STUDIO });
  slug = (await ownerQuery('SELECT public_slug FROM tenant WHERE id = $1', [seed.tenantId])).rows[0].public_slug;
});
after(closePools);

test('the page lists the sets with photos, colours and promo prices; Flip and Flip II are the two sides of one set', async () => {
  assert.equal((await manager.api.put(`${U()}/settings`, { promoUntil: '2099-12-31' })).status, 204);
  const r = await pub.get(`/${slug}/studio`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  site = r.body;
  assert.deepEqual(site.sets.map((s) => [s.number, s.name, s.fromPrice]), [
    [1, 'The Russet', 25000], [2, 'The Moss', 20000], [3, 'Dusk', 25000], [4, 'Halo', 20000], [5, 'The Ivory', 20000],
    [6, 'The Nook', 20000], [7, 'Flip', 15000], [8, 'Flip II', 15000], [9, 'Backdrop', 20000], [10, 'Christmas Shoot', 30000], [11, 'Full House', 121500]]);
  assert.equal(set('Full House').regularPrice,135000);
  assert.equal(set('Full House').discountPct,10);
  assert.deepEqual(set('Flip').options.map((o) => [o.label, o.price]), [['Flip only', 15000], ['Both sides', 25000]]);
  assert.deepEqual(set('Flip II').options.map((o) => [o.label, o.price]), [['Flip II only', 15000], ['Both sides', 25000]]);
  assert.deepEqual(set('Christmas Shoot').options.map((o) => [o.label, o.price]), [['Individual', 30000], ['Group (up to 5)', 40000]]);
  assert.equal(set('Christmas Shoot').sides, undefined, 'Christmas Shoot is one booth with two tiers, not two sides');
  assert.equal(set('Christmas Shoot').photo, '/content-haus/sets/christmas-shoot.jpg');
  assert.equal(set('Christmas Shoot').accent, '#8c2329');
  assert.equal(svc('Flip', 'Both sides'), svc('Flip II', 'Both sides'), 'both sides is one way of selling, offered on each side');
  assert.equal(set('Flip').resourceId, set('Flip II').resourceId, 'one space');
  assert.deepEqual(set('Flip II').sides, ['Flip', 'Flip II']);
  assert.equal(set('Flip').photo, '/content-haus/sets/flip.jpg');
  assert.equal(set('Flip II').photo, '/content-haus/sets/flip-ii.jpg');
  assert.ok(site.sets.every((s) => s.photo?.startsWith('/content-haus/sets/') && /^#[0-9a-f]{6}$/i.test(s.accent)));
  assert.equal(site.depositPct, 75);
  assert.deepEqual(site.promo, { until: '2099-12-31', label: 'Early-bird promo prices' });
  assert.deepEqual(site.package, { minSets: 2, discountPct: 5 });

  assert.equal((await manager.api.put(`${U()}/settings`, { promoUntil: '2020-01-01' })).status, 204);
  assert.equal((await pub.get(`/${slug}/studio`)).body.promo, null, 'the promo note disappears after its date');
  assert.equal((await pub.get('/_site')).body.slug, slug, 'the short link /studio finds the page');
});

test('every set has nine 60-minute sessions, 9am to 6pm (the last starts at 5pm)', async () => {
  const a = (await pub.get(`/${slug}/studio/availability?date=${D}`)).body;
  for (const s of site.sets) {
    assert.equal(a.sets[s.id].length, 9, s.name);
    assert.equal(new Date(a.sets[s.id][0].startsAt).toISOString(), new Date(at(D, '09:00')).toISOString());
    assert.equal(new Date(a.sets[s.id][8].startsAt).toISOString(), new Date(at(D, '17:00')).toISOString());
    assert.ok(a.sets[s.id].every((x) => x.free));
  }
  assert.deepEqual((await pub.get(`/${slug}/studio`)).body.hours, { opens: '09:00', closes: '18:00' });
  assert.ok(set('Halo').options.every((o) => o.maxHours === 9), 'a run is at most the nine sessions of a day');
  const late = await book([{ serviceId: svc('Halo'), startsAt: at(D, '17:00'), hours: 2 }]);
  assert.equal(late.status, 409, 'nothing runs past 6pm');
  assert.match(late.body.error, /Halo/);
  assert.equal((await book([{ serviceId: svc('Halo'), startsAt: at(D, '18:00'), hours: 1 }])).status, 409, 'or starts at 6pm');
  assert.equal((await book([{ serviceId: svc('Halo'), startsAt: at(D, '08:00'), hours: 1 }])).status, 409, 'or starts before 9am');
});

test('the day picker gets the free sessions of every set for a week or a month', async () => {
  const r = await pub.get(`/${slug}/studio/days?from=${D}&days=7`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(Object.keys(r.body.days), Array.from({ length: 7 }, (_, i) => day(4 + i)));
  for (const s of site.sets) assert.equal(r.body.days[D][s.id], 9, s.name);
  assert.equal((await pub.get(`/${slug}/studio/days?from=${D}&days=43`)).status, 400, 'at most six weeks at a time');
  const F = day(30);
  const g = await book([{ serviceId: svc('Halo'), startsAt: at(F, '09:00'), hours: 9 }]);
  assert.equal(g.status, 201, JSON.stringify(g.body));
  const after = (await pub.get(`/${slug}/studio/days?from=${F}&days=1`)).body.days[F];
  assert.equal(after[set('Halo').id], 0, 'a fully booked day shows no free sessions');
  assert.equal(after[set('Dusk').id], 9);
});

let first;
test('several sessions in a row and several sets in one booking: 75% deposit online, balance at the studio', async () => {
  const r = await book([
    { serviceId: svc('The Russet'), startsAt: at(D, '10:00'), hours: 2 },
    { serviceId: svc('The Moss'), startsAt: at(D, '12:00'), hours: 1 },
  ], { fullName: 'Amaka Creates', phone: '08035550001', email: 'amaka@example.com' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  first = r.body;
  assert.equal(first.total, 2 * 25000 + 20000);
  assert.equal(first.discount, 0, 'different hours: no multi-set package');
  assert.equal(first.deposit, 52500);
  assert.match(first.paymentUrl, /\/book\/pay\/POS-/);

  let s = (await pub.get(`/studio-booking/${first.token}`)).body;
  assert.equal(s.status, 'open');
  assert.equal(s.canPay, true);
  assert.equal(s.items.length, 2);
  assert.equal(s.payment.gatewayData, undefined, 'gateway details never reach the page');
  const a = (await pub.get(`/${slug}/studio/availability?date=${D}`)).body;
  const russet = a.sets[set('The Russet').id];
  assert.deepEqual(russet.filter((x) => !x.free).map((x) => new Date(x.startsAt).toISOString()),
    [at(D, '10:00'), at(D, '11:00')].map((x) => new Date(x).toISOString()), 'held while the deposit is paid');

  // The staff point of sale sees it at once.
  const sale = (await desk.api.get(`${U()}/sales`)).body.find((x) => x.sale_number === first.saleNumber);
  assert.ok(sale, 'an online booking is a Content Haus sale');
  const detail = (await desk.api.get(`${U()}/sales/${sale.id}`)).body;
  assert.equal(detail.source, 'online');
  assert.equal(Number(detail.deposit_due), 52500);

  s = await pay(first);
  assert.equal(Number(s.paid), 52500);
  assert.equal(Number(s.balanceDue), 17500);
  assert.equal(s.holdExpiresAt, null, 'a paid deposit ends the hold');
  assert.equal(s.canPay, false);
  assert.ok((await desk.api.get('/api/notifications')).body.items.some((x) => x.title === 'New online booking'), 'the desk is told');

  // The balance is taken at the studio.
  assert.equal((await desk.api.post(`${U()}/sales/${sale.id}/payments`, { method: 'cash', amount: 17500 })).status, 201);
  assert.equal((await pub.get(`/studio-booking/${first.token}`)).body.status, 'paid');
});

test('Flip and Flip II: one side ₦15,000 or both ₦25,000, and never two customers in the same hour', async () => {
  const one = await book([{ serviceId: svc('Flip'), startsAt: at(D, '14:00'), hours: 1 }]);
  assert.equal(one.status, 201, JSON.stringify(one.body));
  assert.equal(one.body.total, 15000);
  assert.equal(one.body.deposit, 11250);
  const otherSide = await book([{ serviceId: svc('Flip II'), startsAt: at(D, '14:00'), hours: 1 }]);
  assert.equal(otherSide.status, 409, 'the other side is not sold to someone else');
  const both = await book([{ serviceId: svc('Flip II', 'Both sides'), startsAt: at(D, '14:00'), hours: 1 }]);
  assert.equal(both.status, 409);
  const a = (await pub.get(`/${slug}/studio/availability?date=${D}`)).body;
  const taken = (name) => a.sets[set(name).id].filter((x) => !x.free).map((x) => new Date(x.startsAt).toISOString());
  assert.deepEqual(taken('Flip II'), taken('Flip'), 'a held hour on one side shows as taken on the other');
  const later = await book([{ serviceId: svc('Flip', 'Both sides'), startsAt: at(D, '15:00'), hours: 1 }]);
  assert.equal(later.status, 201);
  assert.equal(later.body.total, 25000);
  const flipII = await book([{ serviceId: svc('Flip II'), startsAt: at(D, '16:00'), hours: 1 }]);
  assert.equal(flipII.status, 201, 'Flip II is sold on its own too');
  assert.equal(flipII.body.total, 15000);
});

test('Christmas Shoot: Individual ₦30,000 or Group up to 5 ₦40,000 on one independent booth', async () => {
  const ind = await book([{ serviceId: svc('Christmas Shoot', 'Individual'), startsAt: at(D, '11:00'), hours: 1 }]);
  assert.equal(ind.status, 201, JSON.stringify(ind.body));
  assert.equal(ind.body.total, 30000);
  assert.equal(ind.body.deposit, 22500);

  const clash = await book([{ serviceId: svc('Christmas Shoot', 'Group (up to 5)'), startsAt: at(D, '11:00'), hours: 1 }]);
  assert.equal(clash.status, 409, 'Individual and Group share the Christmas Shoot booth');

  const moss = await book([{ serviceId: svc('The Moss'), startsAt: at(D, '11:00'), hours: 1 }]);
  assert.equal(moss.status, 201, 'Christmas Shoot is independent of The Moss');

  const grp = await book([{ serviceId: svc('Christmas Shoot', 'Group (up to 5)'), startsAt: at(D, '12:00'), hours: 1 }]);
  assert.equal(grp.status, 201, JSON.stringify(grp.body));
  assert.equal(grp.body.total, 40000);
  assert.equal(grp.body.deposit, 30000);
});

test('two or more sets held for the same hours get the 5% multi-set package', async () => {
  const r = await book([
    { serviceId: svc('The Russet'), startsAt: at(D, '16:00'), hours: 1 },
    { serviceId: svc('Dusk'), startsAt: at(D, '16:00'), hours: 1 },
  ]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.discount, 2500);
  assert.equal(r.body.total, 47500);
  assert.equal(r.body.deposit, 35625);
});

test('separate sets on different days and times in one booking: one deposit, every set held, one sale at the desk', async () => {
  const D2 = day(5);
  const r = await book([
    { serviceId: svc('Halo'), startsAt: at(D, '09:00'), hours: 1 },
    { serviceId: svc('Backdrop'), startsAt: at(D2, '13:00'), hours: 2 },
    { serviceId: svc('Flip', 'Both sides'), startsAt: at(D2, '10:00'), hours: 1 },
  ]);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const total = Number(set('Halo').options[0].price) + 2 * Number(set('Backdrop').options[0].price) + 25000;
  assert.equal(r.body.total, total);
  assert.equal(r.body.discount, 0, 'different hours: no multi-set package');
  assert.equal(r.body.deposit, Math.ceil(total * 0.75));
  const takenOn = async (date, name) => (await pub.get(`/${slug}/studio/availability?date=${date}`)).body.sets[set(name).id]
    .filter((x) => !x.free).map((x) => new Date(x.startsAt).toISOString());
  assert.ok((await takenOn(D, 'Halo')).includes(new Date(at(D, '09:00')).toISOString()));
  assert.ok((await takenOn(D2, 'Backdrop')).includes(new Date(at(D2, '14:00')).toISOString()));
  assert.ok((await takenOn(D2, 'Flip II')).includes(new Date(at(D2, '10:00')).toISOString()), 'both sides held');
  const s = await pay(r.body);
  assert.equal(s.items.length, 3);
  assert.equal(Number(s.paid), r.body.deposit, 'one payment covers every set');
  assert.equal(Number(s.balanceDue), total - r.body.deposit);
  const sale = (await desk.api.get(`${U()}/sales`)).body.find((x) => x.sale_number === r.body.saleNumber);
  const detail = (await desk.api.get(`${U()}/sales/${sale.id}`)).body;
  assert.equal(Number(detail.deposit_due), r.body.deposit);
});

test('all or nothing: a clash on one set books none of them', async () => {
  const before = (await desk.api.get(`${U()}/sales`)).body.length;
  const r = await book([
    { serviceId: svc('The Ivory'), startsAt: at(D, '10:00'), hours: 1 },
    { serviceId: svc('The Russet'), startsAt: at(D, '11:00'), hours: 1 },
  ]);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Russet/);
  assert.equal((await desk.api.get(`${U()}/sales`)).body.length, before);
});

test('an unpaid hold is released after the hold time; a late payment is flagged for a refund', async () => {
  const r = await book([{ serviceId: svc('The Nook'), startsAt: at(D, '16:00'), hours: 1 }]);
  assert.equal(r.status, 201);
  await ownerQuery(`UPDATE studio_sale SET hold_expires_at = now() - interval '1 minute' WHERE sale_number = $1`, [r.body.saleNumber]);
  const a = (await pub.get(`/${slug}/studio/availability?date=${D}`)).body;
  assert.ok(a.sets[set('The Nook').id].find((x) => new Date(x.startsAt).getTime() === new Date(at(D, '16:00')).getTime()).free, 'free again');
  const s = (await pub.get(`/studio-booking/${r.body.token}`)).body;
  assert.equal(s.status, 'cancelled');
  assert.equal(s.canPay, false);
  assert.equal((await pub.post(`/studio-booking/${r.body.token}/pay`)).status, 400);
  const late = await pay(r.body);
  assert.equal(late.status, 'cancelled');
  assert.equal(Number(late.paid), 0);
  assert.ok((await owner.get('/api/notifications')).body.items.some((x) => x.title === 'Paystack payment needs a refund'));
});

test('a guest who closed the payment page can start a new one while the hold runs', async () => {
  const r = await book([{ serviceId: svc('Backdrop'), startsAt: at(D, '09:00'), hours: 1 }]);
  assert.equal(r.status, 201);
  const reference = decodeURIComponent(r.body.paymentUrl.split('/book/pay/')[1]);
  assert.equal((await pub.post(`/test-payments/${reference}`, { outcome: 'failed' })).status, 204);
  const failed = (await pub.post(`/studio-booking/${r.body.token}/verify`)).body;
  assert.equal(failed.payment.status, 'failed');
  assert.equal(failed.canPay, true);
  const again = await pub.post(`/studio-booking/${r.body.token}/pay`);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.notEqual(again.body.paymentUrl, r.body.paymentUrl);
  const paid = await pay({ token: r.body.token, paymentUrl: again.body.paymentUrl });
  assert.equal(Number(paid.paid), 15000);
});

test('Full House holds all existing booths, applies 10% once and rejects stacking', async () => {
  const date=day(20);
  const full={serviceId:svc('Full House'), startsAt:at(date,'10:00'),hours:1};
  const other={serviceId:svc('The Moss'), startsAt:at(date,'11:00'),hours:1};
  assert.equal((await book([full,other])).status,400);
  const r=await book([full]);
  assert.equal(r.status,201,JSON.stringify(r.body));
  assert.equal(r.body.total,121500);
  assert.equal(r.body.discount,13500);
  assert.equal(r.body.deposit,91125);
  const a=(await pub.get(`/${slug}/studio/availability?date=${date}`)).body;
  for(const s of site.sets) assert.equal(a.sets[s.id].find(x=>x.startsAt===new Date(full.startsAt).toISOString()).free,false,s.name);
  assert.equal((await book([{...other,startsAt:full.startsAt}])).status,409);
  const individual=await book([other]);
  assert.equal(individual.status,201,JSON.stringify(individual.body));
  assert.equal((await book([{...full,startsAt:other.startsAt}])).status,409);
});


test('limits: a guest may hold only a few unpaid bookings; the test page is not open without online booking', async () => {
  await ownerQuery(`UPDATE business_unit_setting SET value = '1' WHERE business_unit_id = $1 AND key = 'online.max_open_per_guest'`, [seed.units.STUDIO]);
  await ownerQuery(`UPDATE studio_sale SET hold_expires_at = NULL WHERE source = 'online'`);
  const g = guest();
  assert.equal((await book([{ serviceId: svc('The Moss'), startsAt: at(D, '15:00'), hours: 1 }], g)).status, 201);
  const second = await book([{ serviceId: svc('The Moss'), startsAt: at(D, '16:00'), hours: 1 }], g);
  assert.equal(second.status, 429);
  await ownerQuery(`UPDATE business_unit_setting SET value = 'false' WHERE business_unit_id = $1 AND key = 'online.enabled'`, [seed.units.STUDIO]);
  assert.equal((await pub.get(`/${slug}/studio`)).status, 404);
  await ownerQuery(`UPDATE business_unit_setting SET value = 'true' WHERE business_unit_id = $1 AND key = 'online.enabled'`, [seed.units.STUDIO]);
});

test('managers set photos, colours, the deposit and the promo date on the Pricelist', async () => {
  const p = (await manager.api.get(`${U()}/pricelist`)).body;
  const halo = p.backgrounds.find((b) => b.code === 'HALO');
  assert.equal((await manager.api.patch(`${U()}/backgrounds/${halo.service_id}`, { photoUrl: '/content-haus/sets/halo-2.jpg', accent: '#112233' })).status, 204);
  assert.equal((await manager.api.patch(`${U()}/backgrounds/${halo.service_id}`, { photoUrl: 'javascript:alert(1)' })).status, 400);
  assert.equal((await desk.api.put(`${U()}/settings`, { depositPct: 10 })).status, 403);
  assert.equal((await manager.api.put(`${U()}/settings`, { depositPct: 50, promoUntil: '2026-12-31' })).status, 204);
  const q = (await manager.api.get(`${U()}/pricelist`)).body;
  assert.equal(q.backgrounds.find((b) => b.code === 'HALO').accent, '#112233');
  assert.equal(q.settings.depositPct, 50);
  assert.equal((await pub.get(`/${slug}/studio`)).body.depositPct, 50);
  assert.deepEqual((await owner.get('/api/audit/verify')).body, { intact: true, firstBrokenId: null });
});
