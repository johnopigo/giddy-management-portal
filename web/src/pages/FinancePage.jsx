import { useState } from 'react';
import { api } from '../lib/api.js';
import { useLoad } from '../lib/useLoad.js';
import { Badge, ErrorNote, PageHeader, formatDateTime } from '../components/ui.jsx';
import { Tabs, formatMoney } from '../components/UnitPicker.jsx';
import { Icon } from '../components/Icon.jsx';
import { todayIn } from '../lib/time.js';
import './accounting.css';

const TYPE_ORDER = ['asset', 'liability', 'equity', 'revenue', 'expense'];
const TYPE_LABELS = { asset: 'Assets', liability: 'Liabilities', equity: 'Equity', revenue: 'Revenue', expense: 'Expenses' };
const TABS = [['overview','Overview'],['transactions','Transactions'],['receivables','Receivables'],['payables','Payables'],
  ['reconciliation','Reconciliation'],['accounts','Chart of accounts'],['tb','Trial balance'],['journal','Journal'],
  ['periods','Month-end'],['statements','Statements']];
const N = (n) => Number(n ?? 0);
const money = n => new Intl.NumberFormat('en-NG', {style:'currency',currency:'NGN', maximumFractionDigits:2, minimumFractionDigits:2}).format(N(n));
const shortMoney = n => new Intl.NumberFormat('en-NG', {style:'currency',currency:'NGN', maximumFractionDigits:0}).format(N(n));
const sum = (rows, fn) => Math.round(rows.reduce((s,r) => s + fn(r), 0) * 100) / 100;
const liquid = a => ['1000','1010','1020'].includes(a.code);
const net = a => N(a.credit) - N(a.debit);
const signed = a => ['liability','equity'].includes(a.account_type) ? -N(a.balance) : N(a.balance);
const label = s => String(s ?? '').replaceAll('_',' ');
const today = () => todayIn('Africa/Lagos');
const monthRange = month => {
  const from = month + '-01';
  const [y,m] = month.split('-').map(Number);
  const end = new Date(Date.UTC(y,m,0)).toISOString().slice(0,10);
  return {from,to: end > today() && from <= today() ? today() : end};
};
function exportCsv(filename, rows) {
  // Protect users opening the export in Excel from formula injection.
  const cell = x => {
    const raw = String(x ?? '');
    const safe = typeof x !== 'number' && /^[\s]*[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
    return '"' + safe.replaceAll('"','""') + '"';
  };
  const url = URL.createObjectURL(new Blob(['\uFEFF' + rows.map(r => r.map(cell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8;'}));
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(url),1000);
}
export function FinancePage() {
  const access = useLoad(() => api.get('/api/finance/units'), []);
  const [tab, setTab] = useState('overview');
  const [chosen,setChosen] = useState('all');
  const [month,setMonth] = useState(() => today().slice(0,7));
  const units = access.data ?? [];
  const unitId = chosen === 'all' || !units.some(u => u.business_unit_id === chosen) ? 'all' : chosen;
  const unit = units.find(u => u.business_unit_id === unitId);
  const canWrite = units.some(u => u.can_post);
  return <>
    <PageHeader title="Accounting" subtitle="Manage financial records, cash balances and business performance across your units."/>
    <ErrorNote error={access.error}/>
    {access.loading && !access.data && <p className="muted">Loading accounting access…</p>}
    {access.data && !units.length && <div className="card muted">You have no visible business units with accounting access.</div>}
    {units.length > 0 && <>
      <Tabs tabs={TABS} value={tab} onChange={setTab}/>
      <div className="row wrap accounting-filters">
        <label className="inline">Business unit <select value={unitId} onChange={e=>setChosen(e.target.value)}>
          <option value="all">All accessible business units</option>
          {units.map(u=><option key={u.business_unit_id} value={u.business_unit_id}>{u.name}</option>)}
        </select></label>
        <label className="inline">Period <input type="month" value={month} max={today().slice(0,7)} onChange={e=>{if(e.target.value && e.target.value <= today().slice(0,7)) setMonth(e.target.value);}}/></label>
        {!canWrite && <Badge tone="neutral">Read-only accounting access</Badge>}
        {unitId==='all' && units.length>1 && <span className="muted small">Combined unit figures, not consolidated accounts.</span>}
      </div>
      <Workspace key={unitId+'|'+month} {...{unitId,unit,units,month,tab,setTab,setChosen}}/>
    </>}
  </>;
}
function Workspace({unitId,unit,units,month,tab,setTab,setChosen}) {
  const [expense,setExpense] = useState(false);
  const [statement,setStatement] = useState('profit');
  const {from,to}=monthRange(month);
  const params=new URLSearchParams({from,to,...(unit ? {unitId}: {})}).toString();
  const dashboard=useLoad(()=>api.get('/api/finance/overview?'+params),[params]);
  const recent=useLoad(()=>api.get('/api/finance/transactions?'+params),[params]);
  const accounts=dashboard.data?.accounts ?? [];
  const revenue=sum(accounts.filter(a=>a.account_type==='revenue'),net);
  const expenses=sum(accounts.filter(a=>a.account_type==='expense'),a=>-net(a));
  const receivables=sum(accounts.filter(a=>a.code==='1100'),a=>N(a.balance));
  const payables=sum(accounts.filter(a=>a.code==='2000'),a=>-N(a.balance));
  const writers=units.filter(u=>u.can_post && (!unit || u.business_unit_id===unitId));
  const chooseUnit=()=><div className="card"><p>Choose a single business unit to view this section.</p><div className="row wrap">{units.map(u=><button className="secondary" key={u.business_unit_id} onClick={()=>setChosen(u.business_unit_id)}>{u.name}</button>)}</div></div>;
  const exportAccounts=()=>exportCsv('ora-accounting-'+month+'.csv',[
    ['ORÄ Accounting',unit?.name ?? 'All accessible units (combined, not consolidated)'],['From',from,'To',to],
    ['Account','Name','Type','Opening (Dr-Cr)','Period debit','Period credit','Closing (Dr-Cr)'],
    ...accounts.map(a=>[a.code,a.name,a.account_type,N(a.opening),N(a.debit),N(a.credit),N(a.balance)])]);
  return <div className="dash">
    <ErrorNote error={dashboard.error}/>
    {(tab==='overview'||tab==='accounts'||tab==='statements') && <div className="row wrap spread">
      <span className="muted small">Ledger records through {to}</span><div className="row wrap">
      {dashboard.data && <button className="secondary" onClick={exportAccounts}><Icon name="reports" size={16}/> Export accounts CSV</button>}
      {writers.length>0 && tab==='overview' && <button className="primary" onClick={()=>setExpense(!expense)}>{expense?'Cancel expense':'+ Record expense'}</button>}
      </div></div>}
    {tab==='overview' && expense && <ExpenseForm writers={writers} onDone={()=>{setExpense(false);dashboard.reload();recent.reload();}}/>}
    {dashboard.loading && !dashboard.data && <p className="muted">Loading ledger…</p>}
    {tab==='overview' && dashboard.data && <>
      <div className="stat-cards">
        <Stat icon="wallet" tone="1" name="Total revenue" value={revenue} foot="Revenue posted in period"/>
        <Stat icon="receipt" tone="5" name="Total expenses" value={expenses} foot="Expenses posted in period"/>
        <Stat icon="reports" tone="2" name="Net profit / loss" value={revenue-expenses} foot={revenue>0?((revenue-expenses)/revenue*100).toFixed(1)+'% net margin':'Revenue less expenses'}/>
        <Stat icon="cash" tone="4" name="Receivables" value={receivables} foot="Guest and client ledger balance"/>
      </div>
      <div className="dash-grid two">
        <section className="panel"><div className="panel-head"><h2>Revenue and expenses</h2><div className="accounting-legend"><span className="accounting-revenue">Revenue</span><span className="accounting-expense">Expenses</span></div></div>
          <MonthChart rows={dashboard.data.monthly}/><p className="muted small">Six months through {to}; booked revenue and expenses, not cash receipts.</p></section>
        <section className="panel"><div className="panel-head"><h2>Cash and bank balances</h2><button className="link" onClick={()=>setTab('reconciliation')}>Reconcile ›</button></div>
          <BalanceList rows={accounts.filter(liquid)} totalLabel="Total recorded balances"/>
          <div className="row spread small"><span className="muted">Supplier balances outstanding</span><strong>{money(payables)}</strong></div>
          <p className="muted small">Clearing balances are not necessarily available cash.</p>
        </section>
      </div>
      <section className="panel"><div className="panel-head"><h2>Recent financial transactions</h2><button className="link" onClick={()=>setTab('transactions')}>View all transactions ›</button></div>
        <ErrorNote error={recent.error}/>{recent.loading && !recent.data?<p className="muted">Loading transactions…</p>:<TransactionsTable rows={(recent.data?.rows ?? []).slice(0,5)}/>}</section>
    </>}
    {tab==='transactions' && <TransactionList key={params} params={params} month={month}/>}
    {dashboard.data && tab==='accounts' && <Accounts rows={accounts}/>}
    {dashboard.data && tab==='receivables' && <section className="card"><h2>Receivables as at {to}</h2><p className="muted small">Ledger balances, not customer ageing. Guest or client deposits may produce credit balances.</p><BalanceList rows={accounts.filter(a=>['1100','1150','1160'].includes(a.code))} totalLabel="Net receivables"/></section>}
    {dashboard.data && tab==='payables' && <section className="card"><h2>Payables as at {to}</h2><p className="muted small">Balances posted to the ledger, not supplier ageing.</p><BalanceList rows={accounts.filter(a=>['2000','2100','2200','2300'].includes(a.code))} totalLabel="Net payables"/></section>}
    {tab==='reconciliation' && (unit ? dashboard.data && <Reconciliation accounts={accounts} unit={unit} date={to}/> : chooseUnit())}
    {tab==='statements' && (unit ? dashboard.data && <Statements accounts={accounts} value={statement} onChange={setStatement} date={to}/> : chooseUnit())}
    {tab==='tb' && (unit ? <TrialBalance unitId={unitId} to={to}/> : chooseUnit())}
    {tab==='journal' && (unit ? <Journal unitId={unitId} from={from} to={to}/> : chooseUnit())}
    {tab==='periods' && (unit ? <Periods unitId={unitId} canClose={unit.can_post}/> : chooseUnit())}
  </div>;
}
function Stat({icon,tone,name,value,foot}) {
  return <div className="stat-card"><div className="stat-top"><span className={'tile-icon tone-'+tone}><Icon name={icon} size={22}/></span><span className="stat-label">{name}</span></div><div className="stat-value">{money(value)}</div><div className="stat-foot muted">{foot}</div></div>;
}
function MonthChart({rows}) {
  const values=rows.flatMap(r=>[N(r.revenue),N(r.expenses)]);
  const upper=Math.max(0,...values), lower=Math.min(0,...values);
  const step=Math.max(1,Math.pow(10,Math.floor(Math.log10(Math.max(upper,-lower,1)))-1));
  const top=Math.max(step,Math.ceil(upper/step)*step), bottom=Math.floor(lower/step)*step;
  const span=top-bottom, zero=(-bottom/span)*100;
  const bar=v=>({height:Math.abs(v)/span*100+'%', bottom:(v>=0?zero:zero+v/span*100)+'%'});
  return <div className="accounting-chart" role="img" aria-label={rows.map(r=>r.month+': revenue '+money(r.revenue)+', expenses '+money(r.expenses)).join('; ')}>
    <div className="accounting-axis"><span>{shortMoney(top)}</span><span>{shortMoney((top+bottom)/2)}</span><span>{shortMoney(bottom)}</span></div>
    <div className="accounting-plot"><div className="accounting-zero" style={{bottom:zero+'%'}}/>
      {rows.map(r=><div className="accounting-month" key={r.month}><div className="accounting-bars">
        <span className="accounting-bar revenue" style={bar(N(r.revenue))} title={money(r.revenue)}/>
        <span className="accounting-bar expense" style={bar(N(r.expenses))} title={money(r.expenses)}/>
      </div><span className="accounting-month-label">{new Date(r.month+'-01T12:00:00Z').toLocaleDateString('en-GB',{month:'short',timeZone:'UTC'})}</span></div>)}
    </div></div>;
}
function BalanceList({rows,totalLabel}) {
  return <><div className="table-wrap"><table className="clean"><tbody>
    {rows.map(a=><tr key={a.code+' '+a.name}><td>{a.name}</td><td className="num"><strong>{money(signed(a))}</strong></td></tr>)}
    </tbody><tfoot><tr><th>{totalLabel}</th><th className="num">{money(sum(rows,signed))}</th></tr></tfoot></table></div>
    {!rows.length && <p className="muted">No accounts of this type.</p>}</>;
}
function Accounts({rows}) {
  return <section className="panel"><h2>Chart of accounts</h2><div className="table-wrap"><table>
    <thead><tr><th>Code</th><th>Account</th><th>Type</th><th className="num">Opening (Dr − Cr)</th><th className="num">Debits</th><th className="num">Credits</th><th className="num">Closing (Dr − Cr)</th></tr></thead>
    <tbody>{rows.map(a=><tr key={a.code+' '+a.name}><td>{a.code}</td><td>{a.name}</td><td>{TYPE_LABELS[a.account_type]}</td><td className="num">{money(a.opening)}</td><td className="num">{money(a.debit)}</td><td className="num">{money(a.credit)}</td><td className="num">{money(a.balance)}</td></tr>)}</tbody>
    </table></div></section>;
}
function TransactionsTable({rows}) {
  return rows.length ? <div className="table-wrap"><table className="clean">
    <thead><tr><th>Date</th><th>Reference</th><th>Description</th><th>Business unit</th><th>Type</th><th className="num">Posting amount</th><th>Status</th></tr></thead>
    <tbody>{rows.map(r=><tr key={r.id}><td>{r.date}</td><td>#{r.id}</td><td>{r.memo || label(r.source_doc_type)}{r.has_receipt&&<> · <a href={'/api/finance/receipts/'+r.id}>Receipt</a></>}</td><td>{r.unit}</td><td>{label(r.source_doc_type)}</td><td className="num">{money(r.amount)}</td><td><Badge tone="good">{r.reverses_entry_id?'Reversal':'Posted'}</Badge></td></tr>)}</tbody>
    </table></div> : <p className="muted">No journal entries in this period.</p>;
}
function TransactionList({params,month}) {
  const [cursor,setCursor]=useState(null);
  const [previous,setPrevious]=useState([]);
  const result=useLoad(()=>api.get('/api/finance/transactions?'+params+(cursor?'&beforeId='+cursor:'')),[params,cursor]);
  const rows=result.data?.rows??[];
  return <section className="panel"><div className="panel-head"><h2>Transactions</h2>
    <button className="secondary" disabled={!rows.length||result.loading} onClick={()=>exportCsv('ora-transactions-'+month+'.csv',[['Date','Journal ID','Description','Unit','Source','Posting amount'],...rows.map(r=>[r.date,r.id,r.memo,r.unit,r.source_doc_type,N(r.amount)])])}>Export page CSV</button></div>
    <ErrorNote error={result.error}/>{result.loading?<p className="muted">Loading…</p>:<TransactionsTable rows={rows}/>}
    <div className="row spread"><button className="secondary" disabled={!previous.length||result.loading} onClick={()=>{setCursor(previous.at(-1));setPrevious(previous.slice(0,-1));}}>Previous</button>
      <button className="secondary" disabled={!result.data?.next||result.loading} onClick={()=>{setPrevious([...previous,cursor]);setCursor(result.data.next);}}>Next</button></div></section>;
}
export function ExpenseForm({writers,onDone,cashier=false,day}) {
  const [unit,setUnit]=useState(writers[0].business_unit_id);
  const [date,setDate]=useState(()=>day ?? today());
  const [account,setAccount]=useState('5500');
  const [payment,setPayment]=useState('1020');
  const [amount,setAmount]=useState('');
  const [memo,setMemo]=useState('');
  const [receipt,setReceipt]=useState(null);
  const [reference]=useState(()=>crypto.randomUUID());
  const [busy,setBusy]=useState(false);
  const [err,setErr]=useState(null);
  const submit=async e=>{
    e.preventDefault(); if(busy)return; setBusy(true);setErr(null);
    try {
      let upload;
      if(receipt){
        if(receipt.size>5*1024*1024 || !['application/pdf','image/jpeg','image/png','image/webp'].includes(receipt.type)) throw new Error('Choose a PDF, JPG, PNG or WebP receipt up to 5 MB.');
        const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Could not read the receipt.'));reader.readAsDataURL(receipt);});
        upload={type:receipt.type,data};
      }
      const response=await api.post('/api/finance/'+(cashier?'cashier/':'')+unit+'/expenses',{date,account,payment,amount:Number(amount),memo,reference,receipt:upload});onDone(response.id);
    }
    catch(error){setErr(error);}finally{setBusy(false);}
  };
  return <section className="card"><h2>Record paid operating expense</h2><p className="muted small">Use only for an expense not already posted through purchasing, POS or another workflow. Creates a permanent balanced entry in an open period.</p>
    <ErrorNote error={err}/><form className="form-grid" onSubmit={submit}>
      <label>Business unit<select value={unit} onChange={e=>setUnit(e.target.value)}>{writers.map(u=><option key={u.business_unit_id} value={u.business_unit_id}>{u.name}</option>)}</select></label>
      <label>Expense date<input type="date" required readOnly={cashier} max={day ?? today()} value={date} onChange={e=>setDate(e.target.value)}/></label>
      <label>Expense account<select value={account} onChange={e=>setAccount(e.target.value)}>{[['5500','General operating expenses'],['5510','Utilities'],['5520','Cleaning and maintenance'],['5530','Marketing and promotion'],['5540','Office and administrative expenses']].map(([c,n])=><option key={c} value={c}>{n}</option>)}</select></label>
      <label>Paid from<select value={payment} onChange={e=>setPayment(e.target.value)}><option value="1020">Bank</option><option value="1000">Cash on hand</option></select></label>
      <label>Amount (₦)<input type="number" min="0.01" max="999999999999.99" step="0.01" required value={amount} onChange={e=>setAmount(e.target.value)}/></label>
      <label>Description / receipt reference<input required minLength={2} maxLength={300} value={memo} onChange={e=>setMemo(e.target.value)}/></label>
      <label className="full">Receipt (optional)<input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" onChange={e=>setReceipt(e.target.files[0]??null)}/><small className="muted">PDF, JPG, PNG or WebP, up to 5 MB.</small></label>
      <div className="full"><button className="primary" disabled={busy}>{busy?'Posting…':'Post expense to ledger'}</button></div>
    </form></section>;
}
function Reconciliation({accounts,unit,date}) {
  const [code,setCode]=useState('1020');
  const [balance,setBalance]=useState('');
  const ledger=sum(accounts.filter(a=>a.code===code),a=>N(a.balance));
  const valid=balance.trim()!=='' && Number.isFinite(Number(balance)) && accounts.some(a=>a.code===code && liquid(a));
  const diff=valid?Math.round((Number(balance)-ledger)*100)/100:null;
  return <section className="panel"><h2>Balance reconciliation worksheet</h2>
    <p className="muted">Compare the recorded closing balance as at {date} to an independently supplied statement or cash count. This worksheet does not change the books or mark transactions reconciled.</p>
    <div className="row wrap"><label>Account<select value={code} onChange={e=>{setCode(e.target.value);setBalance('');}}>{accounts.filter(liquid).map(a=><option value={a.code} key={a.code}>{a.name}</option>)}</select></label>
    <label>Statement / counted balance (₦)<input type="number" step="0.01" value={balance} onChange={e=>setBalance(e.target.value)}/></label></div>
    <div className="row wrap"><strong>Ledger balance: {money(ledger)}</strong><strong>Difference: {diff===null?'—':money(diff)}</strong>
    {diff!==null&&<Badge tone={diff===0?'good':'warn'}>{diff===0?'Balances agree':'Investigate variance'}</Badge>}</div>
    <p className="muted small">Card/POS clearing may include online payments; separate Paystack settlement matching requires a statement import.</p>
    <button className="secondary" disabled={!valid} onClick={()=>exportCsv('ora-reconciliation-'+date+'.csv',[['Unit','Date','Account','Ledger balance','External balance','Variance'],[unit.name,date,code,ledger,Number(balance),diff]])}>Export worksheet CSV</button>
  </section>;
}
function Statements({accounts,value,onChange,date}) {
  const assets=accounts.filter(a=>a.account_type==='asset'), liabilities=accounts.filter(a=>a.account_type==='liability'), equity=accounts.filter(a=>a.account_type==='equity');
  const revenues=accounts.filter(a=>a.account_type==='revenue'), expenses=accounts.filter(a=>a.account_type==='expense');
  const result=sum(revenues,net)-sum(expenses,a=>-net(a));
  const retained=-sum([...revenues,...expenses],a=>N(a.balance));
  const assetsTotal=sum(assets,signed), le=sum([...liabilities,...equity],signed)+retained;
  return <><Tabs value={value} onChange={onChange} tabs={[['profit','Profit & loss'],['balance','Balance sheet'],['cash','Cash movements']]}/>
    <section className="panel"><p className="muted small">Management statements from the posted ledger; not audited financial statements. Closing balances as at {date}.</p>
    {value==='profit'&&<><h2>Profit & loss for selected period</h2><table><tbody>{[...revenues,...expenses].map(a=><tr key={a.code}><td>{a.name}</td><td className="num">{money(a.account_type==='revenue'?net(a):-net(a))}</td></tr>)}</tbody>
    <tfoot><tr><th>Net profit / loss</th><th className="num">{money(result)}</th></tr></tfoot></table></>}
    {value==='balance'&&<><h2>Assets</h2><BalanceList rows={assets} totalLabel="Assets"/><h2>Liabilities</h2><BalanceList rows={liabilities} totalLabel="Liabilities"/><h2>Equity</h2><BalanceList rows={equity} totalLabel="Posted equity"/>
      <table><tbody><tr><td>Accumulated result (unclosed income and expense balances)</td><td className="num">{money(retained)}</td></tr></tbody><tfoot><tr><th>Total liabilities and equity</th><th className="num">{money(le)}</th></tr></tfoot></table><Badge tone={Math.abs(assetsTotal-le)<0.005?'good':'bad'}>{Math.abs(assetsTotal-le)<0.005?'Balanced':'Out of balance'}</Badge></>}
    {value==='cash'&&<><h2>Cash and clearing movements</h2><p className="muted small">Gross account movements, including transfers between cash accounts. Not an operating/investing/financing cash-flow statement.</p><div className="table-wrap"><table><thead><tr><th>Account</th><th className="num">Opening</th><th className="num">Inflows</th><th className="num">Outflows</th><th className="num">Closing</th></tr></thead><tbody>{accounts.filter(liquid).map(a=><tr key={a.code}><td>{a.name}</td><td className="num">{money(a.opening)}</td><td className="num">{money(a.debit)}</td><td className="num">{money(a.credit)}</td><td className="num">{money(a.balance)}</td></tr>)}</tbody></table></div></>}
    </section></>;
}

function TrialBalance({ unitId, to }) {
  const rows = useLoad(() => api.get(`/api/finance/${unitId}/trial-balance?to=${to}`), [unitId,to]);
  if (!rows.data) return <ErrorNote error={rows.error} />;
  const totalDr = rows.data.reduce((s, r) => s + Number(r.debit), 0);
  const totalCr = rows.data.reduce((s, r) => s + Number(r.credit), 0);
  return (
    <section className="card">
      <p className="muted small">Cumulative trial balance through {to}.</p><div className="table-wrap">
        <table>
          <thead><tr><th>Account</th><th className="num">Debits</th><th className="num">Credits</th><th className="num">Balance</th></tr></thead>
          {TYPE_ORDER.map((type) => (
            <tbody key={type}>
              <tr className="group-row"><td colSpan={4}>{TYPE_LABELS[type]}</td></tr>
              {rows.data.filter((r) => r.account_type === type).map((r) => (
                <tr key={r.code} className={Number(r.debit) === 0 && Number(r.credit) === 0 ? 'dim' : ''}>
                  <td><span className="muted small">{r.code}</span> {r.name}</td>
                  <td className="num">{formatMoney(r.debit)}</td>
                  <td className="num">{formatMoney(r.credit)}</td>
                  <td className="num">{formatMoney(Math.abs(Number(r.balance)))} {Number(r.balance) > 0 ? 'Dr' : Number(r.balance) < 0 ? 'Cr' : ''}</td>
                </tr>
              ))}
            </tbody>
          ))}
          <tfoot>
            <tr><th>Totals</th><th className="num">{formatMoney(totalDr)}</th><th className="num">{formatMoney(totalCr)}</th>
              <th className="num">{Math.abs(totalDr - totalCr) < 0.005 ? <Badge tone="good">Balanced</Badge> : <Badge tone="bad">Out by {formatMoney(totalDr - totalCr)}</Badge>}</th></tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function Journal({ unitId,from,to }) {
  const rows = useLoad(() => api.get(`/api/finance/${unitId}/journal?limit=100&from=${from}&to=${to}`), [unitId,from,to]);
  return (
    <section className="card">
      <ErrorNote error={rows.error} />
      {rows.data?.length === 0 && <p className="muted">Nothing posted yet.</p>}
      {rows.data?.map((e) => (
        <div key={e.id} className="journal-entry">
          <div className="row spread">
            <div><strong>#{e.id}</strong> {e.entry_date} · {e.memo || e.source_doc_type.replace('_', ' ')}{e.has_receipt&&<> · <a href={'/api/finance/receipts/'+e.id}>Receipt</a></>}
              {e.reverses_entry_id && <Badge tone="warn">reverses #{e.reverses_entry_id}</Badge>}</div>
            <span className="muted small">{e.posted_by_name ?? 'System'} · {formatDateTime(e.posted_at)}</span>
          </div>
          <table className="inner">
            <tbody>
              {e.lines.map((l, i) => (
                <tr key={i}>
                  <td className={Number(l.credit) > 0 ? 'indent' : ''}>{l.code} {l.name}{l.counterparty ? ` (${l.counterparty})` : ''}</td>
                  <td className="num">{Number(l.debit) > 0 ? formatMoney(l.debit) : ''}</td>
                  <td className="num">{Number(l.credit) > 0 ? formatMoney(l.credit) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}

function Periods({ unitId, canClose }) {
  const periods = useLoad(() => api.get(`/api/finance/${unitId}/periods`), [unitId]);
  const [error, setError] = useState(null);
  const close = async (id) => {
    setError(null);
    try {
      await api.post(`/api/finance/${unitId}/periods/${id}/close`);
      periods.reload();
    } catch (err) {
      setError(err);
    }
  };
  return (
    <section className="card">
      <p className="muted small">All fiscal periods for this unit. Closing a month locks it: nothing more can be posted to it, and it cannot be reopened. Close months in order, after they end.</p>
      <ErrorNote error={error ?? periods.error} />
      <table>
        <thead><tr><th>Month</th><th>Entries</th><th>Status</th><th /></tr></thead>
        <tbody>
          {periods.data?.map((p) => (
            <tr key={p.id}>
              <td>{new Date(`${p.period_start}T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</td>
              <td>{p.entries}</td>
              <td>{p.status === 'closed' ? <Badge>Closed by {p.closed_by_name}</Badge> : <Badge tone="good">Open</Badge>}</td>
              <td>{p.status === 'open' && canClose && <button className="secondary small-btn" onClick={() => close(p.id)}>Close month</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
