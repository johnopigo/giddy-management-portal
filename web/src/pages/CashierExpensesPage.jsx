import { useState } from 'react';
import { useLoad } from '../lib/useLoad.js';
import { api } from '../lib/api.js';
import { Badge, ErrorNote, PageHeader } from '../components/ui.jsx';
import { formatMoney, UnitPicker, useSelectedUnit } from '../components/UnitPicker.jsx';
import { useSession } from '../session.jsx';
import { isITAdministrator } from '../lib/permissions.js';
import { ExpenseForm } from './FinancePage.jsx';

// Cashier-only workspace. It never calls the accounting overview, journals, balances or reports.
export function CashierExpensesPage() {
  const { me } = useSession();
  return isITAdministrator(me) ? <ExpenseReview me={me}/> : <CashierWorkspace/>;
}
function CashierWorkspace() {
  const result=useLoad(()=>api.get('/api/finance/cashier/units'),[]);
  const units=result.data??[];
  const [unitId,setUnitId]=useSelectedUnit(units,'cashier.expenses.unit');
  const unit=units.find(u=>u.business_unit_id===unitId);
  return <>
    <PageHeader title="Record expenses" subtitle="Record paid daily operating expenses for your assigned business unit."
      actions={<UnitPicker units={units} value={unitId} onChange={setUnitId}/>}/>
    <ErrorNote error={result.error}/>
    {result.loading&&!result.data&&<p className="muted">Loading…</p>}
    {result.data&&!unit&&<div className="card muted">You have no active Cashier assignment in a visible unit.</div>}
    {unit&&<CashierDay key={unitId+'|'+unit.day} unit={unit} refresh={result.reload}/>}
  </>;
}
function CashierDay({unit,refresh}) {
  const [posted,setPosted]=useState(null);
  const [formKey,setFormKey]=useState(0);
  const own=useLoad(()=>api.get('/api/finance/cashier/'+unit.business_unit_id+'/expenses'),[unit.business_unit_id]);
  return <>
    {posted&&<div className="card"><Badge tone="good">Expense posted</Badge> Journal reference #{posted}. Your entry has been recorded in the unit's books.</div>}
    <ExpenseForm key={formKey} writers={[unit]} cashier day={unit.day} onDone={id=>{setPosted(id);setFormKey(k=>k+1);own.reload();refresh();}}/>
    <section className="card"><div className="row spread"><h2>My expenses today · {unit.day}</h2><button className="secondary" onClick={()=>{own.reload();refresh();}}>Refresh</button></div>
      <p className="muted small">Only your own posted expenses for this business day are shown. For corrections, contact the owner of the books.</p>
      <ErrorNote error={own.error}/>
      {own.loading?<p className="muted">Loading…</p>:own.data?.length?<div className="table-wrap"><table>
        <thead><tr><th>Reference</th><th>Description</th><th>Category</th><th className="num">Amount</th><th>Status</th></tr></thead>
        <tbody>{own.data.map(e=><tr key={e.id}><td>#{e.id}</td><td>{e.memo}{e.has_receipt&&<> · <a href={'/api/finance/receipts/'+e.id}>Receipt</a></>}</td><td>{e.account}</td><td className="num">{formatMoney(e.amount)}</td><td><Badge tone="good">Posted</Badge></td></tr>)}</tbody>
      </table></div>:<p className="muted">No expenses recorded by you today.</p>}
    </section>
  </>;
}

function ExpenseReview({me}) {
  const units=me.scope.filter(u=>u.access.FIN);
  const [unitId,setUnitId]=useSelectedUnit(units,'it.expenses.unit');
  return <>
    <PageHeader title="Expenses" subtitle="Review recorded expenses and supporting receipts across the business."
      actions={<UnitPicker units={units} value={unitId} onChange={setUnitId}/>}/>
    {unitId&&<ReviewUnit key={unitId} unitId={unitId}/>}
  </>;
}
function ReviewUnit({unitId}) {
  const today=new Date(Date.now()+3600000).toISOString().slice(0,10);
  const [from,setFrom]=useState(today.slice(0,8)+'01');
  const [to,setTo]=useState(today);
  const [before,setBefore]=useState(null);
  const list=useLoad(()=>api.get('/api/finance/transactions?'+new URLSearchParams({from,to,unitId,source:'manual_expense',...(before?{beforeId:before}:{})})),[from,to,unitId,before]);
  return <section className="card">
    <div className="row wrap">
      <label>From<input type="date" value={from} onChange={e=>{setFrom(e.target.value);setBefore(null);}}/></label>
      <label>To<input type="date" value={to} onChange={e=>{setTo(e.target.value);setBefore(null);}}/></label>
      <button className="secondary" onClick={list.reload}>Refresh</button>
    </div>
    <ErrorNote error={list.error}/>
    {list.loading?<p className="muted">Loading…</p>:list.data?.rows?.length?<div className="table-wrap"><table>
      <thead><tr><th>Date</th><th>Reference</th><th>Description</th><th className="num">Amount</th><th>Receipt</th></tr></thead>
      <tbody>{list.data.rows.map(e=><tr key={e.id}><td>{e.date}</td><td>#{e.id}</td><td>{e.memo}</td><td className="num">{formatMoney(e.expenses)}</td><td>{e.has_receipt?<a href={'/api/finance/receipts/'+e.id}>Receipt</a>:'—'}</td></tr>)}</tbody>
    </table></div>:!list.error&&<p className="muted">No expenses for this period.</p>}
    <div className="row wrap">{before&&<button className="secondary" onClick={()=>setBefore(null)}>Newest</button>}{list.data?.next&&<button className="secondary" onClick={()=>setBefore(list.data.next)}>Older expenses</button>}</div>
  </section>;
}
