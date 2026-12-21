import { useState } from 'react';
import { useLoad } from '../lib/useLoad.js';
import { api } from '../lib/api.js';
import { Badge, ErrorNote, PageHeader } from '../components/ui.jsx';
import { formatMoney, UnitPicker, useSelectedUnit } from '../components/UnitPicker.jsx';
import { ExpenseForm } from './FinancePage.jsx';

// Cashier-only workspace. It never calls the accounting overview, journals, balances or reports.
export function CashierExpensesPage() {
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
