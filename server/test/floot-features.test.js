// Features added while the portal ran on Floot: username sign-in, IT editing anyone's sign-in details,
// the message board with checked attachments (now stored on this server's disk), and unit visibility.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resetDatabase, signIn, app, request, closePools, PASSWORD, ownerQuery } from './helpers.js';
import { config } from '../src/config.js';

let seeded;
before(async () => {
  config.uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ora-uploads-'));
  seeded = await resetDatabase();
});
after(closePools);

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4ab0000000049454e44ae426082', 'hex');

test('IT creates a user with a username and a typed temporary password; they sign in with either', async () => {
  const it = await signIn('it@test.local');
  const made = await it.post('/api/users', { email: 'chef@test.local', fullName: 'Head Chef', username: 'chef.ade', temporaryPassword: 'Kitchen-Start-2026' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.user.username, 'chef.ade');
  assert.equal(made.body.temporaryPassword, null, 'a typed password is never sent back');
  const login = (email) => request(app).post('/api/auth/login').set('x-requested-with', 'ora').send({ email, password: 'Kitchen-Start-2026' });
  assert.equal((await login('CHEF.ADE')).status, 204, 'usernames are case-insensitive');
  assert.equal((await login('chef@test.local')).status, 204);
  const wrong = await request(app).post('/api/auth/login').set('x-requested-with', 'ora').send({ email: 'chef.ade', password: 'nope-nope-1' });
  assert.equal(wrong.body.error, 'Email, username or password is incorrect.');
});

test("IT may change the Owner's sign-in details; the Owner must then choose a new password", async () => {
  const it = await signIn('it@test.local');
  const owner = (await it.get('/api/users')).body.find((u) => u.email === 'owner@test.local');
  const patched = await it.patch(`/api/users/${owner.id}`, { username: 'boss', rowVersion: owner.row_version });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  const setPw = await it.post(`/api/users/${owner.id}/set-password`, { temporaryPassword: 'Owner-Temp-2026x' });
  assert.equal(setPw.status, 200, JSON.stringify(setPw.body));
  const me = await signIn('boss', 'Owner-Temp-2026x');
  assert.equal((await me.get('/api/me')).body.user.must_change_password, true);
  // Put the Owner back as the other tests expect.
  const changed = await me.post('/api/me/password', { currentPassword: 'Owner-Temp-2026x', newPassword: PASSWORD });
  assert.ok(changed.status < 300, JSON.stringify(changed.body));
});

test('message board: management posts to everyone with a checked attachment; staff read it; links are signed', async () => {
  const owner = await signIn('owner@test.local');
  const partner = await signIn('partner@test.local');

  const begin = await owner.post('/api/messages/attachments', { fileName: 'notice.png', sizeBytes: PNG.length });
  assert.equal(begin.status, 201, JSON.stringify(begin.body));
  assert.match(begin.body.uploadUrl, /^\/files\/put\?/);
  // The upload link is for exactly this file: a different size is refused, then the real one goes through.
  assert.equal((await request(app).put(begin.body.uploadUrl).set('content-type', 'image/png').send(Buffer.concat([PNG, PNG]))).status, 400);
  assert.equal((await request(app).put(begin.body.uploadUrl).set('content-type', 'image/png').send(PNG)).status, 200);
  assert.equal((await request(app).put(begin.body.uploadUrl).set('content-type', 'image/png').send(PNG)).status, 409, 'one upload per link');
  const tampered = begin.body.uploadUrl.replace(/s=[^&]+/, 's=AAAA');
  assert.equal((await request(app).put(tampered).send(PNG)).status, 403);
  const verified = await owner.post(`/api/messages/attachments/${begin.body.id}/verify`);
  assert.equal(verified.status, 200, JSON.stringify(verified.body));

  const thread = await owner.post('/api/messages', { kind: 'general', subject: 'Opening hours', body: 'We open at 7 from Monday.', attachmentIds: [begin.body.id] });
  assert.equal(thread.status, 201, JSON.stringify(thread.body));

  assert.equal((await partner.get('/api/notifications')).body.unreadMessages, 1);
  const read = await partner.get(`/api/messages/${thread.body.id}`);
  assert.equal(read.status, 200);
  const file = read.body.messages[0].attachments[0];
  assert.equal(file.file_name, 'notice.png');
  const dl = await request(app).get(file.url);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers['content-type'], 'image/png');
  assert.deepEqual(Buffer.from(dl.body), PNG);
  assert.equal((await request(app).get(file.url.replace(/e=\d+/, 'e=9999999999'))).status, 403, 'a changed expiry breaks the signature');
  assert.equal((await partner.get('/api/notifications')).body.unreadMessages, 0, 'opening the conversation marks it read');

  // A file whose bytes do not match its name is rejected and removed.
  const fake = await owner.post('/api/messages/attachments', { fileName: 'virus.pdf', sizeBytes: 12 });
  await request(app).put(fake.body.uploadUrl).send(Buffer.from('MZ-not-a-pdf'));
  assert.equal((await owner.post(`/api/messages/attachments/${fake.body.id}/verify`)).status, 400);
});

test('authors can edit their own message within 5 minutes', async () => {
  const owner = await signIn('owner@test.local');
  const thread = await owner.post('/api/messages', { kind: 'general', subject: 'Typo', body: 'Teh lobby' });
  const msg = (await owner.get(`/api/messages/${thread.body.id}`)).body.messages[0];
  assert.equal((await owner.patch(`/api/messages/items/${msg.id}`, { body: 'The lobby' })).status, 200);
  const after = (await owner.get(`/api/messages/${thread.body.id}`)).body.messages[0];
  assert.equal(after.body, 'The lobby');
  const partner = await signIn('partner@test.local');
  assert.notEqual((await partner.patch(`/api/messages/items/${msg.id}`, { body: 'hijack' })).status, 200);
});

test('only the author of a general message sees who has read it and who has not yet', async () => {
  const owner = await signIn('owner@test.local');
  const partner = await signIn('partner@test.local');
  const it = await signIn('it@test.local');
  const thread = (await owner.post('/api/messages', { kind: 'general', subject: 'Staff meeting', body: 'Friday at 10.' })).body;
  const names = (list) => list.map((p) => p.full_name);

  const before = await owner.get(`/api/messages/${thread.id}/receipts`);
  assert.equal(before.status, 200, JSON.stringify(before.body));
  assert.equal(before.body.read.length, 0);
  const partnerName = (await partner.get('/api/me')).body.user.full_name;
  const ownerName = (await owner.get('/api/me')).body.user.full_name;
  assert.ok(names(before.body.notRead).includes(partnerName), 'the partner has not read it yet');
  assert.ok(!names(before.body.notRead).includes(ownerName), 'the author is not listed');
  assert.equal((await owner.get(`/api/messages/${thread.id}`)).body.thread.is_author, true);

  // The partner opens it twice: they move to "read", with the time of the first visit.
  assert.equal((await partner.get(`/api/messages/${thread.id}`)).body.thread.is_author, false);
  const first = (await owner.get(`/api/messages/${thread.id}/receipts`)).body;
  const seen = first.read.find((p) => p.full_name === partnerName);
  assert.ok(seen?.read_at, 'the partner is now in the read list');
  assert.ok(!names(first.notRead).includes(partnerName));
  await partner.get(`/api/messages/${thread.id}`);
  const again = (await owner.get(`/api/messages/${thread.id}/receipts`)).body.read.find((p) => p.full_name === partnerName);
  assert.equal(again.read_at, seen.read_at, 'the first read time does not move');

  // Nobody else can see the lists, not even moderators who can read the message.
  assert.equal((await partner.get(`/api/messages/${thread.id}/receipts`)).status, 403);
  assert.equal((await it.get(`/api/messages/${thread.id}/receipts`)).status, 403);
  const direct = (await owner.post('/api/messages', { kind: 'direct', subject: 'Hi', body: 'Private', recipientId: (await partner.get('/api/me')).body.user.id })).body;
  assert.equal((await owner.get(`/api/messages/${direct.id}/receipts`)).status, 403, 'private conversations have no read lists');
  assert.equal((await it.get(`/api/messages/${direct.id}/receipts`)).status, 404, 'outsiders cannot even tell it exists');
});

test('a conversation shows as unread until it is opened, and the Messages count matches the list', async () => {
  const owner = await signIn('owner@test.local');
  const partner = await signIn('partner@test.local');
  const partnerId = (await partner.get('/api/me')).body.user.id;
  // Open everything first so only the new conversation counts.
  for (const t of (await partner.get('/api/messages')).body.threads) await partner.get(`/api/messages/${t.id}`);
  assert.equal((await partner.get('/api/notifications')).body.unreadMessages, 0);

  const direct = (await owner.post('/api/messages', { kind: 'direct', subject: 'Rota', body: 'Can you cover Sunday?', recipientId: partnerId })).body;
  await owner.post(`/api/messages/${direct.id}/replies`, { body: 'Morning shift only.' });
  const row = (who) => who.get('/api/messages').then((r) => r.body.threads.find((t) => t.id === direct.id));

  assert.equal((await row(partner)).unread, true, 'new for the recipient');
  assert.equal((await row(owner)).unread, false, 'never unread for the sender');
  assert.equal((await partner.get('/api/notifications')).body.unreadMessages, 1, 'two messages, one conversation');

  await partner.get(`/api/messages/${direct.id}`);
  assert.equal((await row(partner)).unread, false, 'opening it clears the cue');
  assert.equal((await partner.get('/api/notifications')).body.unreadMessages, 0);

  // The partner's own reply does not make it unread for them, but does for the owner until they open it.
  await partner.post(`/api/messages/${direct.id}/replies`, { body: 'Yes, fine.' });
  assert.equal((await row(partner)).unread, false);
  assert.equal((await row(owner)).unread, true);
  await owner.get(`/api/messages/${direct.id}`);
  assert.equal((await row(owner)).unread, false);
});

test('the Owner can hide a unit until it launches; it then disappears for everyone else', async () => {
  const owner = await signIn('owner@test.local');
  const fnb = seeded.units.FNB;
  assert.ok(fnb, 'seeded F&B unit');
  assert.equal((await owner.put(`/api/org/business-units/${fnb}/visibility`, { visible: false })).status, 200);
  const partner = await signIn('partner@test.local');
  assert.equal((await partner.put(`/api/org/business-units/${fnb}/visibility`, { visible: true })).status, 404, 'only the Owner and IT decide');
  const units = (await owner.get('/api/org')).body.businessUnits.map((u) => u.id);
  assert.ok(!units.includes(fnb));
  assert.ok((await owner.get('/api/org?includeHidden=1')).body.businessUnits.some((u) => u.id === fnb && !u.portal_visible));
  assert.equal((await owner.put(`/api/org/business-units/${fnb}/visibility`, { visible: true })).status, 200);
});

test('the Owner can switch on a unit that has no on/off row yet, and see its online booking switch', async () => {
  const owner = await signIn('owner@test.local');
  const apt = seeded.units.APARTMENTS;
  await ownerQuery('DELETE FROM portal_unit_visibility WHERE business_unit_id = $1', [apt]);
  const before = (await owner.get('/api/org?includeHidden=1')).body.businessUnits.find((u) => u.id === apt);
  assert.equal(typeof before.online_enabled, 'boolean');
  const partner = await signIn('partner@test.local');
  assert.equal((await partner.put(`/api/org/business-units/${apt}/visibility`, { visible: true })).status, 404, 'still only the Owner and IT');
  const on = await owner.put(`/api/org/business-units/${apt}/visibility`, { visible: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.visible, true);
  assert.ok((await owner.get('/api/org')).body.businessUnits.some((u) => u.id === apt && u.portal_visible));
});

test('the IT Administrator sees every unit and can use both switches; online booking of the partnership Spa stays with its partner', async () => {
  const it = await signIn('it@test.local');
  const { APARTMENTS: apt, SPA: spa } = seeded.units;
  const units = (await it.get('/api/org?includeHidden=1')).body.businessUnits;
  assert.equal(units.length, Object.keys(seeded.units).length, 'IT sees hidden units too');
  assert.equal(units.find((u) => u.id === apt).can_set_online, true);
  assert.equal(units.find((u) => u.id === spa).can_set_online, false);
  assert.equal((await it.put(`/api/org/business-units/${apt}/visibility`, { visible: false })).status, 200);
  assert.equal((await it.put(`/api/org/business-units/${apt}/visibility`, { visible: true })).status, 200);
  const on = await it.put(`/api/org/business-units/${apt}/online-booking`, { enabled: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal((await it.get('/api/org?includeHidden=1')).body.businessUnits.find((u) => u.id === apt).online_enabled, true);
  assert.equal((await it.put(`/api/org/business-units/${spa}/online-booking`, { enabled: true })).status, 404);
  const partner = await signIn('partner@test.local');
  assert.equal((await partner.put(`/api/org/business-units/${spa}/online-booking`, { enabled: true })).status, 200);
  assert.equal((await partner.put(`/api/org/business-units/${apt}/online-booking`, { enabled: false })).status, 404);
  assert.equal((await it.get(`/api/org/business-units/${apt}/settings`)).body.length ?? 0, 0, 'IT still reads no unit settings');
  await it.put(`/api/org/business-units/${apt}/online-booking`, { enabled: false });
});
