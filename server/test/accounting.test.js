import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resetDatabase, signIn, closePools, ownerQuery, staffMember, asUser } from './helpers.js';
let seed, owner, it, partner, cashier, cashier2, day;
const range=()=>'?from='+day+'&to='+day;
const body=(memo='Cleaning materials', amount=2500)=>({date:day, account:'5520', payment:'1000', amount, memo, reference:randomUUID()});
before(async()=>{
  seed=await resetDatabase();
  [owner,it,partner]=await Promise.all([signIn('owner@test.local'),signIn('it@test.local'),signIn('partner@test.local')]);
  day=(await ownerQuery("SELECT to_char(now() AT TIME ZONE 'Africa/Lagos','YYYY-MM-DD') AS day")).rows[0].day;
  const dept=(await owner.get('/api/org')).body.departments.find(d=>d.name==='Bar');
  cashier=await staffMember(owner,{email:'expensecashier@test.local',role:'CASHIER',businessUnitId:seed.units.FNB,departmentId:dept.id});
  cashier2=await staffMember(owner,{email:'expensecashier2@test.local',role:'CASHIER',businessUnitId:seed.units.FNB,departmentId:dept.id});
  await ownerQuery(`SELECT fin.post_entry($1,$2,'test_sale','test-1','Sale',
    '[{"code":"1000","debit":10000},{"code":"4000","credit":10000}]')`,[seed.units.FNB,day]);
});
after(closePools);

test('IT Administrator sees every unit accounting and reports without write privileges',async()=>{
  const me=(await it.get('/api/me')).body;
  assert.ok(me.permissions.some(p=>p.code==='accounting.read'));
  assert.equal(me.scope.length,4);
  assert.ok(me.scope.every(s=>s.access.FIN==='read'));
  const units=(await it.get('/api/finance/units')).body;
  assert.deepEqual(new Set(units.map(u=>u.business_unit_id)),new Set([seed.units.FNB,seed.units.APARTMENTS,seed.units.STUDIO,seed.units.SPA]));
  assert.ok(units.every(u=>!u.can_post));
  const r=await it.get('/api/finance/overview'+range()+'&unitId='+seed.units.FNB);
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal(Number(r.body.accounts.find(a=>a.code==='4000').credit),10000);
  assert.equal((await it.get('/api/finance/overview'+range()+'&unitId='+seed.units.SPA)).status,200);
  assert.ok((await it.get('/api/finance/'+seed.units.SPA+'/trial-balance')).body.length>0);
  assert.equal((await it.post('/api/finance/'+seed.units.FNB+'/expenses',body())).status,403);
  assert.deepEqual((await it.get('/api/finance/cashier/units')).body,[]);
  assert.equal((await it.get('/api/reports/summary'+range())).body.units.length,4);
});

test('cashier has dedicated assigned-unit expense workspace but no Accounting ledger endpoints',async()=>{
  const me=(await cashier.api.get('/api/me')).body;
  assert.ok(me.permissions.some(p=>p.code==='expenses.record'));
  assert.ok(!me.permissions.some(p=>p.code==='accounting.read'));
  assert.deepEqual((await cashier.api.get('/api/finance/units')).body,[]);
  assert.deepEqual((await cashier.api.get('/api/reports/summary'+range())).body.units,[]);
  assert.equal((await cashier.api.get('/api/finance/overview'+range()+'&unitId='+seed.units.FNB)).status,403);
  for(const endpoint of ['trial-balance','journal','periods'])
    assert.deepEqual((await cashier.api.get('/api/finance/'+seed.units.FNB+'/'+endpoint)).body,[]);
  const units=(await cashier.api.get('/api/finance/cashier/units')).body;
  assert.deepEqual(units.map(u=>u.business_unit_id),[seed.units.FNB]);
  assert.equal((await cashier.api.get('/api/finance/cashier/'+seed.units.STUDIO+'/expenses')).status,403);
  assert.equal((await cashier.api.post('/api/finance/cashier/'+seed.units.STUDIO+'/expenses',body())).status,403);
  assert.equal((await cashier.api.post('/api/finance/'+seed.units.FNB+'/expenses',body())).status,403);
});

test('cashier expense creates one balanced journal entry and appears in Accounting; cannot see another cashier expense',async()=>{
  const url='/api/finance/cashier/'+seed.units.FNB+'/expenses';
  const expense=body();
  const r=await cashier.api.post(url,expense);
  assert.equal(r.status,201,JSON.stringify(r.body));
  assert.equal((await cashier.api.post(url,expense)).status,409,'duplicate reference');
  assert.equal((await cashier.api.post(url,{...body(),date:'2000-01-01'})).status,403);
  assert.equal((await cashier.api.post(url,{...body(),amount:-15})).status,400);
  assert.equal((await cashier.api.post(url,{...body(),account:'4000'})).status,400);
  const own=(await cashier.api.get(url)).body;
  assert.equal(own.length,1);
  assert.equal(Number(own[0].amount),2500);
  assert.deepEqual((await cashier2.api.get(url)).body,[]);
  const visible=(await asUser(cashier.userId,seed.tenantId,'SELECT source_doc_type FROM journal_entry')).rows;
  assert.deepEqual(visible,[{source_doc_type:'manual_expense'}]);
  assert.equal((await asUser(cashier2.userId,seed.tenantId,'SELECT * FROM journal_line')).rowCount,0);
  const r2=await owner.get('/api/finance/overview'+range()+'&unitId='+seed.units.FNB);
  assert.equal(r2.status,200,JSON.stringify(r2.body));
  assert.equal(Number(r2.body.accounts.find(a=>a.code==='5520').debit),2500);
  assert.equal(Number(r2.body.accounts.find(a=>a.code==='1000').balance),7500);
  const tb=(await owner.get('/api/finance/'+seed.units.FNB+'/trial-balance')).body;
  assert.equal(tb.reduce((n,a)=>n+Number(a.balance),0),0);
  const tx=(await it.get('/api/finance/transactions'+range()+'&unitId='+seed.units.FNB)).body;
  assert.ok(tx.rows.some(t=>t.id===r.body.id && Number(t.expenses)===2500));
  assert.equal((await owner.get('/api/audit/verify')).body.intact,true);
});

test('owner can record a paid expense, IT cannot close periods, partner cannot see owner unit',async()=>{
  const r=await owner.post('/api/finance/'+seed.units.FNB+'/expenses',body('Utility bill',500));
  assert.equal(r.status,201,JSON.stringify(r.body));
  const periods=(await it.get('/api/finance/'+seed.units.FNB+'/periods')).body;
  assert.ok(periods.length);
  assert.equal((await it.post('/api/finance/'+seed.units.FNB+'/periods/'+periods[0].id+'/close')).status,403);
  assert.equal((await partner.get('/api/finance/overview'+range()+'&unitId='+seed.units.FNB)).status,403);
  assert.deepEqual((await partner.get('/api/finance/units')).body.map(u=>u.business_unit_id),[seed.units.SPA]);
});

test('optional receipt is posted atomically and visible only to permitted accounting users and its cashier',async()=>{
  const url='/api/finance/cashier/'+seed.units.FNB+'/expenses';
  const bytes=Buffer.from('%PDF-1.4\nreceipt test\n%%EOF');
  const receipt={type:'application/pdf',data:bytes.toString('base64')};
  const r=await cashier.api.post(url,{...body('Stationery',300),receipt});
  assert.equal(r.status,201,JSON.stringify(r.body));
  const path='/api/finance/receipts/'+r.body.id;
  assert.equal((await cashier.api.get(url)).body.find(e=>e.id===r.body.id).has_receipt,true);
  for(const api of [owner,it,cashier.api]){
    const dl=await api.get(path);
    assert.equal(dl.status,200);
    assert.match(dl.headers['content-disposition'],/^attachment/);
    assert.equal(dl.headers['content-type'],'application/pdf');
  }
  assert.equal((await cashier2.api.get(path)).status,404);
  assert.equal((await partner.get(path)).status,404);
  const tx=(await it.get('/api/finance/transactions'+range()+'&unitId='+seed.units.FNB)).body;
  assert.ok(tx.rows.find(t=>t.id===r.body.id).has_receipt);
  const review=(await it.get('/api/finance/transactions'+range()+'&unitId='+seed.units.FNB+'&source=manual_expense')).body;
  assert.ok(review.rows.some(t=>t.id===r.body.id));
  assert.ok(review.rows.every(t=>t.source_doc_type==='manual_expense'));
  const invalid=body('Invalid receipt',100);
  assert.equal((await cashier.api.post(url,{...invalid,receipt:{...receipt,data:Buffer.from('not PDF').toString('base64')}})).status,400);
  assert.equal((await ownerQuery('SELECT count(*)::int AS n FROM journal_entry WHERE source_doc_id=$1',[invalid.reference])).rows[0].n,0);
});
