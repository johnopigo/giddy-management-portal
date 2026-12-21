import express, { Router } from 'express';
import { z } from 'zod';
import { parse } from '../lib/validate.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';

const unitParam = z.object({ businessUnitId: z.uuid() });
const periodParams = z.object({ businessUnitId: z.uuid(), id: z.uuid() });
const tbQuery = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });
const journalQuery = z.object({
  beforeId: z.coerce.number().int().positive().optional(),
  from: z.iso.date().optional(), to: z.iso.date().optional(),
  accountCode: z.string().regex(/^[0-9]{4}$/).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});


const accountingQuery = z.object({
  from: z.iso.date(), to: z.iso.date(), unitId: z.uuid().optional(),
  beforeId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  source: z.literal('manual_expense').optional(),
});
const expenseSchema = z.object({
  date: z.iso.date(), account: z.enum(['5500','5510','5520','5530','5540']),
  payment: z.enum(['1000','1020']), amount: z.number().positive().max(999999999999.99)
    .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 0.01, 'Use no more than two decimal places'),
  memo: z.string().trim().min(2).max(300), reference: z.uuid(),
  receipt: z.object({type:z.enum(['application/pdf','image/jpeg','image/png','image/webp']),data:z.string().min(4).max(6990508)}).optional(),
});
const receiptJson = express.json({limit:'7mb'});
function receiptBytes(receipt) {
  if (!receipt) return null;
  const bytes=Buffer.from(receipt.data,'base64');
  if (bytes.length<1 || bytes.length>5*1024*1024 || bytes.toString('base64')!==receipt.data)
    throw badRequest('Receipt is invalid or larger than 5 MB.');
  const head=bytes.subarray(0,12);
  const valid=receipt.type==='application/pdf' ? head.subarray(0,5).toString()==='%PDF-' :
    receipt.type==='image/jpeg' ? head.subarray(0,3).equals(Buffer.from([255,216,255])) :
    receipt.type==='image/png' ? head.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) :
    head.subarray(0,4).toString()==='RIFF' && head.subarray(8,12).toString()==='WEBP';
  if(!valid) throw badRequest('Receipt does not match the selected file type.');
  return bytes;
}
async function recordExpense(c,businessUnitId,p,bytes) {
  const id=(await c.query('SELECT fin.record_expense($1,$2,$3,$4,$5,$6,$7)::text AS id',
    [businessUnitId,p.date,p.account,p.payment,p.amount,p.memo,p.reference])).rows[0].id;
  if(bytes) await c.query('INSERT INTO expense_receipt (journal_entry_id,tenant_id,content_type,contents) VALUES ($1,sec.current_tenant_id(),$2,$3)',[id,p.receipt.type,bytes]);
  return id;
}
const range = (req) => {
  const q = parse(accountingQuery, req.query);
  if (q.from > q.to || (Date.parse(q.to) - Date.parse(q.from)) / 86400000 > 365)
    throw badRequest('Choose a valid date range of up to one year.');
  return q;
};

async function accountingUnits(c, unitId = null) {
  return (await c.query(`
    SELECT bu.id AS business_unit_id, bu.name, bu.code, bu.management_model,
           (sec.has_scope(bu.id, 'FIN', true) AND sec.has_scope(bu.id, 'CFG', true)) AS can_post
      FROM business_unit bu LEFT JOIN portal_unit_visibility pv ON pv.business_unit_id = bu.id
     WHERE bu.tenant_id = sec.current_tenant_id() AND (sec.is_it_admin() OR (bu.is_active AND coalesce(pv.visible, bu.unit_type = 'content_studio')))
       AND sec.has_perm('accounting.read', bu.id)
       AND ($1::uuid IS NULL OR bu.id = $1)
     ORDER BY bu.name`, [unitId])).rows;
}
async function selectedIds(c, unitId) {
  const units = await accountingUnits(c, unitId);
  if (unitId && !units.length) throw forbidden('You do not have accounting access to this unit.');
  return units.map(u => u.business_unit_id);
}

export function financeRoutes() {
  const router = Router();

  router.get('/units', async (req, res) => {
    res.json(await req.db(c => accountingUnits(c)));
  });

  // All figures derive from the existing immutable double-entry ledger; no sales or payment
  // data is copied. Account balances are brought forward, while income and expenses are period movements.
  router.get('/overview', async (req, res) => {
    const q = range(req);
    const data = await req.db(async c => {
      const ids = await selectedIds(c, q.unitId);
      const accounts = (await c.query(`
        SELECT a.code, a.name, a.account_type,
               COALESCE(sum(l.debit) FILTER (WHERE e.entry_date BETWEEN $1 AND $2), 0) AS debit,
               COALESCE(sum(l.credit) FILTER (WHERE e.entry_date BETWEEN $1 AND $2), 0) AS credit,
               COALESCE(sum(l.debit-l.credit) FILTER (WHERE e.entry_date < $1), 0) AS opening,
               COALESCE(sum(l.debit-l.credit) FILTER (WHERE e.entry_date <= $2), 0) AS balance
          FROM ledger_account a LEFT JOIN journal_line l ON l.account_id = a.id
          LEFT JOIN journal_entry e ON e.id = l.journal_entry_id
         WHERE a.business_unit_id = ANY($3::uuid[])
         GROUP BY a.code,a.name,a.account_type ORDER BY a.code`,
        [q.from,q.to,ids])).rows;
      const monthly = (await c.query(`
        WITH months AS (
          SELECT gs::date AS month FROM generate_series(
            date_trunc('month',$1::date::timestamp) - interval '5 months',
            date_trunc('month',$1::date::timestamp), interval '1 month') gs
        ), movements AS (
          SELECT date_trunc('month',e.entry_date::timestamp)::date AS month,
                 sum(l.credit-l.debit) FILTER (WHERE a.account_type = 'revenue') AS revenue,
                 sum(l.debit-l.credit) FILTER (WHERE a.account_type = 'expense') AS expenses
            FROM journal_entry e JOIN journal_line l ON l.journal_entry_id = e.id
            JOIN ledger_account a ON a.id = l.account_id
           WHERE e.business_unit_id = ANY($2::uuid[]) AND e.entry_date <= $1
             AND e.entry_date >= date_trunc('month',$1::date::timestamp) - interval '5 months'
           GROUP BY 1
        )
        SELECT to_char(m.month,'YYYY-MM') AS month, coalesce(v.revenue,0) AS revenue,
               coalesce(v.expenses,0) AS expenses
          FROM months m LEFT JOIN movements v USING(month) ORDER BY m.month`, [q.to,ids])).rows;
      return { accounts, monthly };
    });
    res.json(data);
  });

  // Paginate entries, not journal lines: each row represents a complete balanced posting.
  router.get('/transactions', async (req, res) => {
    const q = range(req);
    const data = await req.db(async c => {
      const ids = await selectedIds(c, q.unitId);
      const rows = (await c.query(`
        SELECT e.id::text AS id, to_char(e.entry_date,'YYYY-MM-DD') AS date,
               e.source_doc_type, e.source_doc_id, e.memo, bu.name AS unit,
               e.reverses_entry_id::text AS reverses_entry_id,
               EXISTS(SELECT 1 FROM expense_receipt r WHERE r.journal_entry_id=e.id) AS has_receipt,
               coalesce(sum(l.debit),0) AS amount,
               coalesce(sum(l.credit-l.debit) FILTER (WHERE a.account_type='revenue'),0) AS revenue,
               coalesce(sum(l.debit-l.credit) FILTER (WHERE a.account_type='expense'),0) AS expenses
          FROM journal_entry e JOIN business_unit bu ON bu.id = e.business_unit_id
          JOIN journal_line l ON l.journal_entry_id = e.id JOIN ledger_account a ON a.id = l.account_id
         WHERE e.business_unit_id = ANY($3::uuid[]) AND e.entry_date BETWEEN $1 AND $2
           AND ($4::bigint IS NULL OR e.id < $4) AND ($5::text IS NULL OR e.source_doc_type=$5)
         GROUP BY e.id,bu.name ORDER BY e.id DESC LIMIT 101`,
        [q.from,q.to,ids,q.beforeId ?? null,q.source ?? null])).rows;
      return { rows: rows.slice(0,100), next: rows.length > 100 ? rows[99].id : null };
    });
    res.json(data);
  });

  // Cashier workspace: only active cashier assignments, only today's own entries.
  router.get('/cashier/units', async (req,res) => {
    res.json(await req.db(async c => (await c.query(`
      SELECT bu.id AS business_unit_id, bu.name, to_char(now() AT TIME ZONE bu.time_zone,'YYYY-MM-DD') AS day
        FROM business_unit bu LEFT JOIN portal_unit_visibility pv ON pv.business_unit_id=bu.id
       WHERE bu.tenant_id=sec.current_tenant_id() AND bu.is_active
         AND coalesce(pv.visible, bu.unit_type='content_studio') AND sec.has_perm('expenses.record',bu.id)
       ORDER BY bu.name`)).rows));
  });
  router.get('/cashier/:businessUnitId/expenses', async (req,res) => {
    const {businessUnitId}=parse(unitParam,req.params);
    const rows=await req.db(async c => {
      const allowed=(await c.query(`
        SELECT 1 FROM business_unit bu LEFT JOIN portal_unit_visibility pv ON pv.business_unit_id=bu.id
        WHERE bu.id=$1 AND bu.tenant_id=sec.current_tenant_id() AND bu.is_active
          AND coalesce(pv.visible,bu.unit_type='content_studio') AND sec.has_perm('expenses.record',bu.id)`,[businessUnitId])).rowCount;
      if(!allowed) throw forbidden();
      return (await c.query(`
        SELECT e.id::text AS id, e.memo, to_char(e.entry_date,'YYYY-MM-DD') AS date,
               a.name AS account, l.debit AS amount, e.posted_at,
               EXISTS(SELECT 1 FROM expense_receipt r WHERE r.journal_entry_id=e.id) AS has_receipt
          FROM journal_entry e JOIN business_unit bu ON bu.id=e.business_unit_id
          JOIN journal_line l ON l.journal_entry_id=e.id JOIN ledger_account a ON a.id=l.account_id
         WHERE e.business_unit_id=$1 AND e.source_doc_type='manual_expense'
           AND e.posted_by=sec.current_user_id() AND e.entry_date=(now() AT TIME ZONE bu.time_zone)::date AND l.debit>0
         ORDER BY e.id DESC LIMIT 200`,[businessUnitId])).rows;
    });
    res.json(rows);
  });
  router.post('/cashier/:businessUnitId/expenses', receiptJson, async (req,res) => {
    const {businessUnitId}=parse(unitParam,req.params);
    const p=parse(expenseSchema,req.body);
    const bytes=receiptBytes(p.receipt);
    const id=await req.db(async c => {
      const allowed=(await c.query(`
        SELECT 1 FROM business_unit bu LEFT JOIN portal_unit_visibility pv ON pv.business_unit_id=bu.id
        WHERE bu.id=$1 AND bu.tenant_id=sec.current_tenant_id() AND bu.is_active
          AND coalesce(pv.visible,bu.unit_type='content_studio') AND sec.has_perm('expenses.record',bu.id)
          AND $2::date=(now() AT TIME ZONE bu.time_zone)::date`,[businessUnitId,p.date])).rowCount;
      if(!allowed) throw forbidden('Cashier expenses are limited to assigned units and the current business day.');
      return recordExpense(c,businessUnitId,p,bytes);
    });
    res.status(201).json({id});
  });

  router.post('/:businessUnitId/expenses', receiptJson, async (req,res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const p = parse(expenseSchema,req.body);
    const bytes=receiptBytes(p.receipt);
    const id = await req.db(async c => {
      const units = await accountingUnits(c,businessUnitId);
      if (!units[0]?.can_post) throw forbidden('You do not have permission to record expenses in this unit.');
      return recordExpense(c,businessUnitId,p,bytes);
    });
    res.status(201).json({id});
  });

  // Downloads are authenticated and RLS checks access to the associated expense on every request.
  router.get('/receipts/:id', async (req,res) => {
    const {id}=parse(z.object({id:z.string().regex(/^[1-9][0-9]{0,17}$/)}),req.params);
    const receipt=await req.db(async c=>(await c.query('SELECT content_type,contents FROM expense_receipt WHERE journal_entry_id=$1',[id])).rows[0]);
    if(!receipt) throw notFound('Receipt not found.');
    const ext={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[receipt.content_type];
    res.set({'Content-Type':receipt.content_type,'Content-Disposition':`attachment; filename="expense-${id}.${ext}"`,
      'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"});
    res.send(receipt.contents);
  });

  // Trial balance: every account with its debit and credit totals and balance. Must sum to zero.
  router.get('/:businessUnitId/trial-balance', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const q = parse(tbQuery, req.query);
    const rows = await req.db(async (c) => (await c.query(
      `SELECT a.code, a.name, a.account_type,
              coalesce(sum(l.debit), 0) AS debit, coalesce(sum(l.credit), 0) AS credit,
              coalesce(sum(l.debit), 0) - coalesce(sum(l.credit), 0) AS balance
         FROM ledger_account a
         LEFT JOIN journal_line l ON l.account_id = a.id
              AND EXISTS (SELECT 1 FROM journal_entry e WHERE e.id = l.journal_entry_id
                           AND ($2::date IS NULL OR e.entry_date >= $2) AND ($3::date IS NULL OR e.entry_date <= $3))
        WHERE a.business_unit_id = $1 AND sec.has_perm('accounting.read', a.business_unit_id)
        GROUP BY a.code, a.name, a.account_type ORDER BY a.code`,
      [businessUnitId, q.from ?? null, q.to ?? null])).rows);
    res.json(rows);
  });

  router.get('/:businessUnitId/journal', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const q = parse(journalQuery, req.query);
    const rows = await req.db(async (c) => (await c.query(
      `SELECT e.id::int AS id, e.entry_date, e.source_doc_type, e.source_doc_id, e.memo, e.reverses_entry_id::int AS reverses_entry_id,
              sec.user_name(e.posted_by) AS posted_by_name, e.posted_at,
              EXISTS(SELECT 1 FROM expense_receipt r WHERE r.journal_entry_id=e.id) AS has_receipt,
              (SELECT jsonb_agg(jsonb_build_object('code', a.code, 'name', a.name, 'debit', l.debit, 'credit', l.credit,
                                                   'counterparty', cp.name) ORDER BY l.debit DESC, a.code)
                 FROM journal_line l JOIN ledger_account a ON a.id = l.account_id
                 LEFT JOIN business_unit cp ON cp.id = l.counterparty_business_unit_id
                WHERE l.journal_entry_id = e.id) AS lines
         FROM journal_entry e
        WHERE e.business_unit_id = $1 AND sec.has_perm('accounting.read', e.business_unit_id) AND ($2::bigint IS NULL OR e.id < $2)
          AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM journal_line l JOIN ledger_account a ON a.id = l.account_id
                                           WHERE l.journal_entry_id = e.id AND a.code = $3))
          AND ($5::date IS NULL OR e.entry_date >= $5) AND ($6::date IS NULL OR e.entry_date <= $6)
        ORDER BY e.id DESC LIMIT $4`,
      [businessUnitId, q.beforeId ?? null, q.accountCode ?? null, q.limit, q.from ?? null, q.to ?? null])).rows);
    res.json(rows);
  });

  router.get('/:businessUnitId/periods', async (req, res) => {
    const { businessUnitId } = parse(unitParam, req.params);
    const rows = await req.db(async (c) => (await c.query(
      `SELECT p.id, p.period_start, p.period_end, p.status, sec.user_name(p.closed_by) AS closed_by_name, p.closed_at,
              (SELECT count(*)::int FROM journal_entry e WHERE e.period_id = p.id) AS entries
         FROM fiscal_period p WHERE p.business_unit_id = $1 AND sec.has_perm('accounting.read', p.business_unit_id) ORDER BY p.period_start DESC`, [businessUnitId])).rows);
    res.json(rows);
  });

  router.post('/:businessUnitId/periods/:id/close', async (req, res) => {
    const { id } = parse(periodParams, req.params);
    await req.db((c) => c.query('SELECT fin.close_period($1)', [id]));
    res.status(204).end();
  });

  return router;
}
