// The partnership model: who can read and change what, enforced by row-level security.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { resetDatabase, signIn, closePools, ownerQuery } from './helpers.js';

let seed, owner, it, partner;
before(async () => {
  seed = await resetDatabase();
  [owner, it, partner] = await Promise.all([
    signIn('owner@test.local'), signIn('it@test.local'), signIn('partner@test.local')]);
});
after(closePools);

const settingsUrl = (unit) => `/api/org/business-units/${seed.units[unit]}/settings`;

test('owner reads and writes settings in owner-managed units', async () => {
  for (const unit of ['APARTMENTS', 'FNB', 'STUDIO']) {
    const keys = (await owner.get(settingsUrl(unit))).body.map((x) => x.key);
    assert.ok(keys.includes('tax.vat_pct') && keys.includes('charges.service_pct'), unit);
    assert.equal(keys.includes('online.enabled'), unit !== 'FNB', `${unit}: online booking settings only where bookable`);
    assert.equal((await owner.put(`${settingsUrl(unit)}/tax.vat_pct`, { value: 7.5 })).status, 200, unit);
  }
});

test('owner reads Spa settings but cannot change them', async () => {
  assert.ok((await owner.get(settingsUrl('SPA'))).body.some((x) => x.key === 'tax.vat_pct'));
  const res = await owner.put(`${settingsUrl('SPA')}/tax.vat_pct`, { value: 0 });
  assert.equal(res.status, 403);
  const after = await partner.get(settingsUrl('SPA'));
  assert.equal(after.body.find((s) => s.key === 'tax.vat_pct').value, 7.5, 'value unchanged');
});

test('spa partner reads and writes Spa settings only', async () => {
  assert.equal((await partner.put(`${settingsUrl('SPA')}/charges.service_pct`, { value: 12 })).status, 200);
  for (const unit of ['APARTMENTS', 'FNB', 'STUDIO']) {
    assert.deepEqual((await partner.get(settingsUrl(unit))).body, [], `${unit} hidden from partner`);
    assert.equal((await partner.put(`${settingsUrl(unit)}/tax.vat_pct`, { value: 0 })).status, 403, unit);
  }
});

test('IT Administrator has tenant-wide read access, including Spa and all settings', async () => {
  for (const unit of ['APARTMENTS', 'FNB', 'STUDIO', 'SPA']) {
    assert.ok((await it.get(settingsUrl(unit))).body.some(x=>x.key==='tax.vat_pct'), unit);
    assert.equal((await it.put(settingsUrl(unit)+'/tax.vat_pct',{value:0})).status,403);
  }
  const me = await it.get('/api/me');
  assert.equal(me.body.is_it_admin,true);
  assert.equal(me.body.scope.length,4);
  for(const unit of me.body.scope) assert.deepEqual(unit.access,{OPS:'read',FIN:'read',CFG:'read',SEN:'read'});
});

test('departments: owner cannot add one to the Spa; the partner can', async () => {
  const body = { businessUnitId: seed.units.SPA, branchId: seed.branchId, name: 'Steam Room', kind: 'treatment' };
  assert.equal((await owner.post('/api/org/departments', body)).status, 403);
  assert.equal((await partner.post('/api/org/departments', body)).status, 201);
  const fnb = { businessUnitId: seed.units.FNB, branchId: seed.branchId, name: 'Pastry', kind: 'kitchen' };
  assert.equal((await partner.post('/api/org/departments', fnb)).status, 403);
  assert.equal((await owner.post('/api/org/departments', fnb)).status, 201);
});

test('only the owner manages business units', async () => {
  const body = {
    legalEntityId: (await owner.get('/api/org')).body.legalEntities[0].id,
    code: 'EVENTS', name: 'Events Hall', unitType: 'content_studio', managementModel: 'owner',
  };
  assert.equal((await partner.post('/api/org/business-units', body)).status, 403);
  assert.equal((await it.post('/api/org/business-units', body)).status, 403);
  assert.equal((await owner.post('/api/org/business-units', body)).status, 201);
});

test('owner scope for a newly added owner unit is granted automatically', async () => {
  const me = await owner.get('/api/me');
  const events = me.body.scope.find((s) => s.code === 'EVENTS');
  assert.equal(events.access.FIN, 'write');
  const itEvents=(await it.get('/api/me')).body.scope.find(s=>s.code==='EVENTS');
  assert.deepEqual(itEvents.access,{OPS:'read',FIN:'read',CFG:'read',SEN:'read'});
});

test('owner sees everything in the Spa, sensitive data included, but only reads', async () => {
  const spa = (await owner.get('/api/me')).body.scope.find((s) => s.code === 'SPA');
  assert.deepEqual(spa.access, { OPS: 'read', FIN: 'read', CFG: 'read', SEN: 'read' });
});

test('new module read permissions are inherited automatically, without write privileges', async()=>{
  await ownerQuery("INSERT INTO permission(code,description,is_read_only) VALUES ('future.read','Read a future module',true),('future.write','Change a future module',false)");
  const me=(await it.get('/api/me')).body;
  assert.ok(me.permissions.some(p=>p.code==='future.read'));
  assert.ok(!me.permissions.some(p=>p.code==='future.write'));
  await ownerQuery("UPDATE permission SET is_read_only=false WHERE code='future.read'");
  assert.ok(!(await it.get('/api/me')).body.permissions.some(p=>p.code==='future.read'));
});
test('IT still sees hidden businesses in organisation and scope',async()=>{
  const id=seed.units.FNB;
  await it.put('/api/org/business-units/'+id+'/visibility',{visible:false});
  try {
    assert.ok((await it.get('/api/me')).body.scope.some(u=>u.business_unit_id===id));
    assert.ok((await it.get('/api/org')).body.businessUnits.some(u=>u.id===id&&!u.portal_visible));
    assert.ok((await it.get('/api/finance/units')).body.some(u=>u.business_unit_id===id));
  } finally {await it.put('/api/org/business-units/'+id+'/visibility',{visible:true});}
});
