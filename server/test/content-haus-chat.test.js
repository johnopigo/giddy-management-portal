// The ORÄ Content Haus chat page (/chat): ads link to it with ?from=<platform>, the page opens a
// WhatsApp chat with the studio's number, and each tap on that button is counted per platform.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { resetDatabase, signIn, closePools, staffMember, ownerQuery, request, app } from './helpers.js';
import { chatSource, waDigits } from '../src/routes/chatPublic.js';

let seed, owner, manager, desk, slug;
const U = () => `/api/content-house/${seed.units.STUDIO}`;
const pub = {
  get: (url) => request(app).get(`/api/public${url}`),
  post: (url, body) => request(app).post(`/api/public${url}`).set('x-requested-with', 'ora').send(body ?? {}),
};
const tap = (from) => pub.post(`/${slug}/chat/tap`, { unitId: seed.units.STUDIO, from });
const taps = async () => Object.fromEntries((await manager.api.get(`${U()}/chat-taps`)).body.sources.map((s) => [s.source, s.recent]));

before(async () => {
  seed = await resetDatabase();
  await ownerQuery('SELECT ch.seed_pricelist($1)', [seed.units.STUDIO]);
  owner = await signIn('owner@test.local');
  manager = await staffMember(owner, { email: 'chat-manager@test.local', role: 'UNIT_MANAGER', businessUnitId: seed.units.STUDIO });
  desk = await staffMember(owner, { email: 'chat-desk@test.local', role: 'FRONT_DESK', businessUnitId: seed.units.STUDIO });
  slug = (await ownerQuery('SELECT public_slug FROM tenant WHERE id = $1', [seed.tenantId])).rows[0].public_slug;
});
after(closePools);

test('platform names and WhatsApp numbers are tidied up', () => {
  assert.equal(chatSource('TikTok'), 'tiktok');
  assert.equal(chatSource('ig'), 'instagram');
  assert.equal(chatSource('twitter'), 'x');
  assert.equal(chatSource('myspace'), 'other');
  assert.equal(chatSource(''), 'direct');
  assert.equal(chatSource(undefined), 'direct');
  assert.equal(waDigits('+234 910 006 4877'), '2349100064877');
  assert.equal(waDigits('09100064877'), '2349100064877');
  assert.equal(waDigits('00234-9100064877'), '2349100064877');
  assert.equal(waDigits('12345'), null);
});

test('managers set the WhatsApp number on the Pricelist; the public page shows it as wa.me wants it', async () => {
  let r = await pub.get(`/${slug}/chat`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.whatsapp, null, 'no number yet: no button');
  assert.equal(r.body.unit.id, seed.units.STUDIO);

  assert.equal((await manager.api.put(`${U()}/settings`, { chatWhatsapp: '12' })).status, 400);
  assert.equal((await manager.api.put(`${U()}/settings`, { chatWhatsapp: '0910 006 4877' })).status, 204);
  const pl = await manager.api.get(`${U()}/pricelist`);
  assert.equal(pl.body.settings.chatWhatsapp, '+2349100064877', 'stored with + and the country code');

  r = await pub.get(`/${slug}/chat`);
  assert.equal(r.body.whatsapp, '2349100064877');
  assert.equal(r.body.bookingOpen, true);

  assert.equal((await desk.api.put(`${U()}/settings`, { chatWhatsapp: '+2348000000000' })).status >= 400, true, 'the desk cannot change it');
});

test('each tap is counted per platform; nothing else is kept', async () => {
  for (const from of ['tiktok', 'tiktok', 'facebook', 'Instagram', 'somewhere', null]) assert.equal((await tap(from)).status, 204);
  const t = await taps();
  assert.equal(t.tiktok, 2);
  assert.equal(t.facebook, 1);
  assert.equal(t.instagram, 1);
  assert.equal(t.other, 1);
  assert.equal(t.direct, 1);
  assert.equal(t.youtube, 0);
  const cols = (await ownerQuery(`SELECT column_name FROM information_schema.columns WHERE table_name = 'chat_tap' ORDER BY 1`)).rows.map((r) => r.column_name);
  assert.deepEqual(cols, ['business_unit_id', 'day', 'source', 'taps', 'tenant_id']);
});

test('taps cannot be written by staff directly, nor counted for another unit', async () => {
  assert.equal((await pub.post(`/${slug}/chat/tap`, { unitId: seed.units.SPA ?? '00000000-0000-4000-8000-000000000000', from: 'tiktok' })).status, 404);
  await assert.rejects(ownerQuery(`SET ROLE giddy_app; INSERT INTO chat_tap VALUES ($1, $2, current_date, 'tiktok', 99)`,
    [seed.tenantId, seed.units.STUDIO]));
});

test('the page works while online booking is off, and stops when the studio is switched off in the portal', async () => {
  await ownerQuery(`UPDATE business_unit_setting SET value = 'false' WHERE business_unit_id = $1 AND key = 'online.enabled'`, [seed.units.STUDIO]);
  let r = await pub.get(`/${slug}/chat`);
  assert.equal(r.status, 200);
  assert.equal(r.body.bookingOpen, false);
  await ownerQuery('UPDATE portal_unit_visibility SET visible = false WHERE business_unit_id = $1', [seed.units.STUDIO]);
  r = await pub.get(`/${slug}/chat`);
  assert.equal(r.status, 404);
  assert.equal((await tap('tiktok')).status, 404);
});
