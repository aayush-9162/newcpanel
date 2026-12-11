// Customer Analysis — data for the /customer-analysis page.
//
// Everything is worked out from two warehouse tables, loaded once and kept in
// memory (the header Refresh button reloads them):
//   SaleWRT    — every sales posting. One order (wrt_so_no) has many rows
//                (lines, adjustments, +/- reversals), so each order is collapsed
//                to: its customer, its FIRST posting date (the real order
//                date), and its net amount (SUM of wrt_sls).
//   CustMaster — name, address, phone and e-mail per customer id.
// An order counts as a purchase only when its net amount is above zero, so
// fully returned / cancelled / $0 tickets never make someone a "customer".
//
// The page then asks small questions (period summary, top customers, loyalty
// groups, win-back list, search, one customer's profile) that are answered from
// memory — no heavy SQL per click. Read-only; nothing is written anywhere.

import { runSql, runMysql } from './upstream.js';
import { requireRouteAccess } from './auth.js';

const ROUTE = '/customer-analysis';
const TTL_MS = 65 * 60 * 1000;        // reload from the warehouse about hourly (just past the SQL cache's hour)

const ORDERS_SQL = `
SELECT wrt_so_no AS so, MAX(wrt_cust_id) AS c, MIN(wrt_cng_bdat) AS d, SUM(wrt_sls) AS amt,
       MAX(wrt_pft_ctr) AS pc, MAX(wrt_slm_1) AS slm
FROM SaleWRT GROUP BY wrt_so_no`;
// (No LTRIM/RTRIM inside the aggregates: trimming 4.7M rows in SQL made this
// query ~5x slower. The padded values are trimmed here in JS instead.)

const CUST_SQL = `
SELECT RTRIM(cust_id) AS id, RTRIM(cust_nam) AS nam, RTRIM(cust_st_1) AS st, RTRIM(cust_city) AS city, RTRIM(cust_state) AS state,
       RTRIM(cust_zip_cod) AS zip, RTRIM(cust_phone_no) AS phone, RTRIM(cust_phone_no_2) AS phone2, RTRIM(cust_email) AS email
FROM CustMaster`;

// ── Small helpers ────────────────────────────────────────────────────────────
const DAY = 86_400_000;
const str = (v) => String(v ?? '').trim();
const dayOf = (v) => {
  if (v instanceof Date) return Math.floor(v.getTime() / DAY);
  const m = str(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? Math.floor(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY) : null;
};
const iso = (n) => (n == null ? null : new Date(n * DAY).toISOString().slice(0, 10));
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
const phoneOf = (v) => { const d = str(v).replace(/\D/g, ''); return d.length >= 7 && !/^0+$/.test(d) ? d : ''; };
const emailOf = (v) => { const e = str(v); return /@/.test(e) ? e : ''; };
// CustMaster names look like "000005000135 | Dundale, Mark".
const nameOf = (v) => str(v).replace(/^\s*\d+\s*\|\s*/, '').replace(/\s+/g, ' ').trim();
// Companies, finance / lease providers and trade accounts buy very differently
// from a household, so the page can leave them out. A name that reads like a
// business, or an account with 20+ orders, is treated as one.
const BIZ_RE = /\b(LLC|L\.L\.C|INC|INCORPORATED|CORP|CORPORATION|COMPANY|FINANCIAL|FINANCE|CREDIT|LEASING|ACCEPTANCE|CONSTRUCTION|HOMES|HOUSING|REALTY|PROPERTIES|RENTALS|ENTERPRISES|SERVICES|FURNITURE|INTERIORS|APARTMENTS|MANAGEMENT|BUILDERS|ASSOCIATES|FOUNDATION|MINISTRIES|HOSPITAL|HOTEL|RESORT|AARON'?S)\b/i;
const BIZ_ORDERS = 20;

// Loyalty groups, judged on the day of the newest sale on file.
// "months" = months since the customer's last purchase.
export const SEGMENTS = [
  { key: 'best',     label: 'Best',      rule: '3 or more purchases, last one within 2 years' },
  { key: 'regular',  label: 'Regular',   rule: '2 purchases, last one within 2 years' },
  { key: 'new',      label: 'New',       rule: 'First and only purchase within the last 12 months' },
  { key: 'onetime',  label: 'One-time',  rule: 'One purchase, 1 to 3 years ago' },
  { key: 'slipping', label: 'Slipping',  rule: '2 or more purchases, but none for 2 to 4 years' },
  { key: 'lost',     label: 'Lost',      rule: 'Nothing for over 3 years (one-time) or over 4 years (repeat)' },
];
function segmentOf(c, asOf) {
  const months = (asOf - c.last) / 30.44;
  if (c.n >= 3 && months <= 24) return 'best';
  if (c.n === 2 && months <= 24) return 'regular';
  if (c.n === 1 && months <= 12) return 'new';
  if (c.n === 1 && months <= 36) return 'onetime';
  if (c.n >= 2 && months <= 48) return 'slipping';
  return 'lost';
}

// ── Dataset (pure: takes the two query functions, returns the in-memory model) ─
export async function buildDataset(sqlFn, mysqlFn) {
  // Salesperson initials → name. Best effort and started first so a slow
  // upstream never holds the load up; the page falls back to the initials.
  const namesP = Promise.resolve()
    .then(() => mysqlFn('SELECT rv_code, name, is_active, id FROM employees ORDER BY is_active ASC, id ASC', []))
    .catch(() => null);
  // One after the other on purpose: both result sets are large, and fetching
  // them at the same time was slower in total than back to back.
  const ordersRes = await sqlFn(ORDERS_SQL, []);
  const custRes = await sqlFn(CUST_SQL, []);
  const slmNames = new Map();
  const emp = await namesP;
  for (const e of emp?.data || []) { const k = str(e.rv_code).toUpperCase(); if (k && str(e.name)) slmNames.set(k, str(e.name)); }

  const master = new Map();
  for (const r of custRes?.data || []) {
    const id = str(r.id);
    if (!id) continue;
    master.set(id, {
      name: nameOf(r.nam), street: str(r.st), city: str(r.city), state: str(r.state), zip: str(r.zip),
      phone: phoneOf(r.phone), phone2: phoneOf(r.phone2), email: emailOf(r.email),
    });
  }

  const customers = new Map();
  const soToCust = new Map();
  let asOf = 0;
  for (const r of ordersRes?.data || []) {
    const id = str(r.c); const day = dayOf(r.d);
    if (!id || day == null) continue;
    const o = { so: Number(r.so), day, amt: money(r.amt), pc: Number(r.pc) || 0, slm: str(r.slm).toUpperCase() };
    let c = customers.get(id);
    if (!c) {
      const m = master.get(id) || {};
      c = { id, name: m.name || `Customer ${id.replace(/^0+/, '')}`, street: m.street || '', city: m.city || '', state: m.state || '', zip: m.zip || '',
        phone: m.phone || '', phone2: m.phone2 || '', email: m.email || '', all: [], orders: [], n: 0, spend: 0, first: null, last: null };
      customers.set(id, c);
    }
    c.all.push(o);
    soToCust.set(o.so, id);
    if (day > asOf) asOf = day;
  }
  for (const c of customers.values()) {
    c.all.sort((a, b) => a.day - b.day || a.so - b.so);
    c.orders = c.all.filter((o) => o.amt > 0);
    c.n = c.orders.length;
    c.spend = money(c.orders.reduce((t, o) => t + o.amt, 0));
    c.first = c.n ? c.orders[0].day : null;
    c.last = c.n ? c.orders[c.n - 1].day : null;
    const lastOrder = c.n ? c.orders[c.n - 1] : null;
    c.store = lastOrder ? lastOrder.pc : 0;          // "home" store = where they last bought
    c.slm = lastOrder ? lastOrder.slm : '';
    c.biz = BIZ_RE.test(c.name) || c.n >= BIZ_ORDERS;
    c.nameLc = c.name.toLowerCase();
    c.seg = c.n ? segmentOf(c, asOf) : null;
  }
  // Only people who actually bought something are "customers" here.
  const buyers = [...customers.values()].filter((c) => c.n > 0);
  return { customers, buyers, soToCust, slmNames, asOf, loadedAt: Date.now() };
}

// ── Questions answered from the dataset (all pure) ───────────────────────────
const slmName = (ds, code) => (code ? ds.slmNames.get(code) || code : '');
const inScope = (c, { biz }) => biz || !c.biz;
const storeOk = (pc, store) => store === 'all' || pc === Number(store);
const row = (ds, c, extra = {}) => ({
  id: c.id, name: c.name, city: c.city, state: c.state, phone: c.phone, email: c.email, biz: c.biz, seg: c.seg,
  lifeOrders: c.n, lifeSpend: c.spend, first: iso(c.first), last: iso(c.last), salesperson: slmName(ds, c.slm), store: c.store, ...extra,
});

function periodStats(ds, fromDay, toDay, opts) {
  const out = { customers: 0, newCustomers: 0, returning: 0, revenue: 0, newRevenue: 0, returningRevenue: 0, orders: 0 };
  const list = [];
  for (const c of ds.buyers) {
    if (!inScope(c, opts)) continue;
    let spend = 0, cnt = 0;
    for (const o of c.orders) {
      if (o.day < fromDay) continue;
      if (o.day > toDay) break;
      if (storeOk(o.pc, opts.store)) { spend += o.amt; cnt += 1; }
    }
    if (!cnt) continue;
    const isNew = c.first >= fromDay;        // their first-ever purchase falls in this period
    out.customers += 1; out.orders += cnt; out.revenue += spend;
    if (isNew) { out.newCustomers += 1; out.newRevenue += spend; } else { out.returning += 1; out.returningRevenue += spend; }
    list.push({ c, spend: money(spend), cnt, isNew });
  }
  out.revenue = money(out.revenue); out.newRevenue = money(out.newRevenue); out.returningRevenue = money(out.returningRevenue);
  out.repeatRate = out.customers ? (out.returning / out.customers) * 100 : null;
  out.avgSpend = out.customers ? money(out.revenue / out.customers) : null;
  out.avgOrders = out.customers ? out.orders / out.customers : null;
  return { stats: out, list };
}

export function overview(ds, { from, to, store = 'all', biz = false, top = 100 }) {
  const opts = { store, biz };
  const fromDay = dayOf(from), toDay = dayOf(to);
  const cur = periodStats(ds, fromDay, toDay, opts);
  // Same dates one year earlier.
  const shift = (s) => `${Number(s.slice(0, 4)) - 1}${s.slice(4)}`;
  const prev = periodStats(ds, dayOf(shift(from)), dayOf(shift(to)), opts).stats;

  // Month by month inside the period: customers buying, split by whether that
  // month was their first-ever purchase.
  const months = new Map();
  for (const { c } of cur.list) {
    const seen = new Set();
    for (const o of c.orders) {
      if (o.day < fromDay) continue;
      if (o.day > toDay) break;
      if (!storeOk(o.pc, store)) continue;
      const ym = iso(o.day).slice(0, 7);
      let m = months.get(ym);
      if (!m) { m = { ym, newCustomers: 0, returning: 0, revenue: 0 }; months.set(ym, m); }
      m.revenue += o.amt;
      if (seen.has(ym)) continue;
      seen.add(ym);
      if (iso(c.first).slice(0, 7) === ym) m.newCustomers += 1; else m.returning += 1;
    }
  }
  const byMonth = [...months.values()].sort((a, b) => a.ym.localeCompare(b.ym)).map((m) => ({ ...m, revenue: money(m.revenue) }));

  const topCustomers = cur.list.sort((a, b) => b.spend - a.spend).slice(0, top)
    .map(({ c, spend, cnt, isNew }) => row(ds, c, { spend, orders: cnt, isNew }));
  return {
    from, to, store, biz, asOf: iso(ds.asOf),
    current: cur.stats, lastYear: prev, byMonth, top: topCustomers,
    hiddenBusiness: biz ? 0 : ds.buyers.filter((c) => c.biz).length,
  };
}

const homeOk = (c, store) => store === 'all' || c.store === Number(store);

export function segments(ds, { store = 'all', biz = false }) {
  const groups = new Map(SEGMENTS.map((s) => [s.key, { ...s, customers: 0, spend: 0, orders: 0 }]));
  let total = 0;
  for (const c of ds.buyers) {
    if (!inScope(c, { biz }) || !homeOk(c, store)) continue;
    const g = groups.get(c.seg); if (!g) continue;
    g.customers += 1; g.spend += c.spend; g.orders += c.n; total += 1;
  }
  return {
    asOf: iso(ds.asOf), total,
    groups: [...groups.values()].map((g) => ({ ...g, spend: money(g.spend), avgSpend: g.customers ? money(g.spend / g.customers) : null, share: total ? (g.customers / total) * 100 : 0 })),
  };
}

export function segmentList(ds, { key, store = 'all', biz = false, limit = 200 }) {
  const all = ds.buyers.filter((c) => c.seg === key && inScope(c, { biz }) && homeOk(c, store)).sort((a, b) => b.spend - a.spend);
  return { key, count: all.length, rows: all.slice(0, limit).map((c) => row(ds, c)) };
}

// Good customers who have gone quiet: spent at least `minSpend` in total, last
// purchase more than `months` ago (but within `maxMonths`, so the list stays
// reachable people rather than decade-old records).
export function winback(ds, { minSpend = 3000, months = 12, maxMonths = 60, store = 'all', biz = false, limit = 300 }) {
  const all = [];
  for (const c of ds.buyers) {
    if (!inScope(c, { biz }) || !homeOk(c, store) || c.spend < minSpend) continue;
    const quiet = (ds.asOf - c.last) / 30.44;
    if (quiet > months && quiet <= maxMonths) all.push(c);
  }
  all.sort((a, b) => b.spend - a.spend);
  return {
    asOf: iso(ds.asOf), minSpend, months, maxMonths, count: all.length,
    spend: money(all.reduce((t, c) => t + c.spend, 0)),
    withPhone: all.filter((c) => c.phone).length, withEmail: all.filter((c) => c.email).length,
    rows: all.slice(0, limit).map((c) => row(ds, c, { quietMonths: Math.round((ds.asOf - c.last) / 30.44) })),
  };
}

export function search(ds, q, limit = 25) {
  const text = str(q).toLowerCase();
  if (text.length < 2) return [];
  const digits = text.replace(/\D/g, '');
  const hits = new Map();
  if (/^[\d\s().+-]+$/.test(text) && digits.length >= 3) {
    // A number: a sale number, a customer id or (part of) a phone number.
    const viaSale = ds.soToCust.get(Number(digits));
    if (viaSale && ds.customers.get(viaSale)?.n) hits.set(viaSale, ds.customers.get(viaSale));
    for (const c of ds.buyers) {
      if (hits.size >= 400) break;
      if (c.id.replace(/^0+/, '') === digits.replace(/^0+/, '') || (digits.length >= 4 && (c.phone.includes(digits) || c.phone2.includes(digits)))) hits.set(c.id, c);
    }
  } else {
    const words = text.split(/[\s,]+/).filter(Boolean);     // "mark dundale" finds "Dundale, Mark"
    for (const c of ds.buyers) if (words.every((w) => c.nameLc.includes(w))) hits.set(c.id, c);
  }
  return [...hits.values()].sort((a, b) => b.last - a.last).slice(0, limit).map((c) => row(ds, c));
}

export function profile(ds, id) {
  const c = ds.customers.get(str(id));
  if (!c) return null;
  const byYear = new Map();
  for (const o of c.orders) { const y = iso(o.day).slice(0, 4); byYear.set(y, money((byYear.get(y) || 0) + o.amt)); }
  return {
    ...row(ds, c), street: c.street, zip: c.zip, phone2: c.phone2,
    avgOrder: c.n ? money(c.spend / c.n) : null,
    quietMonths: c.last != null ? Math.round((ds.asOf - c.last) / 30.44) : null,
    asOf: iso(ds.asOf),
    byYear: [...byYear.entries()].map(([year, spend]) => ({ year, spend })),
    // Every ticket, newest first — returns / $0 tickets are flagged, not hidden.
    orders: [...c.all].reverse().map((o) => ({ so: o.so, date: iso(o.day), amount: o.amt, store: o.pc, salesperson: slmName(ds, o.slm), counted: o.amt > 0 })),
  };
}

// ── Cache + routes ───────────────────────────────────────────────────────────
// The first load reads ~100k orders and ~87k customers, which can take a while,
// so: (1) it is started in the background shortly after the server starts,
// (2) concurrent callers share one load, and (3) once there is data, an expired
// copy keeps answering while a fresh one loads behind the scenes.
let cached = null;      // { at, promise, value?, refreshing? }
export function clearCustomerCache() { cached = null; }
function dataset() {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.promise;
  if (cached?.value) {
    const stale = cached;
    if (!stale.refreshing) {
      stale.refreshing = true;
      buildDataset(runSql, runMysql)
        .then((value) => { if (cached === stale) cached = { at: Date.now(), promise: Promise.resolve(value), value }; })
        .catch(() => { stale.refreshing = false; stale.at = Date.now() - TTL_MS + 5 * 60 * 1000; });   // try again in 5 minutes
    }
    return Promise.resolve(stale.value);
  }
  const entry = { at: Date.now(), promise: null };
  entry.promise = buildDataset(runSql, runMysql).then((value) => { entry.value = value; return value; });
  entry.promise.catch(() => { if (cached === entry) cached = null; });   // never keep a failure
  cached = entry;
  return entry.promise;
}

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(str(s)) && dayOf(s) != null;
const storeOf = (v) => (['1', '2'].includes(str(v)) ? str(v) : 'all');
const flag = (v) => str(v) === '1' || str(v) === 'true';
const intIn = (v, min, max, dflt) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= min && n <= max ? n : dflt; };

// Items still on open POs for a customer's sales (live from the system).
async function openPoItems(c) {
  const sos = c.all.slice(-150).map((o) => o.so).filter((n) => Number.isInteger(n) && n > 0);
  if (!sos.length) return [];
  const res = await runSql(`
WITH l AS (SELECT r.PONo, r.Seq, MAX(RTRIM(r.ItemId)) AS ItemId, MAX(RTRIM(r.ItemDesc1)) AS Desc1, MAX(RTRIM(r.ItemDesc2)) AS Desc2,
                  MAX(r.QtyOrd) AS qo, SUM(ISNULL(r.QtyRecd, 0)) AS qr, MAX(ISNULL(r.SONo, 0)) AS SONo, MAX(r.DueDate) AS DueDate,
                  MAX(RTRIM(r.Vendor)) AS Vendor
           FROM PORecvDtls r WHERE r.SONo IN (${sos.join(',')}) GROUP BY r.PONo, r.Seq)
SELECT l.PONo, l.ItemId, l.Desc1, l.Desc2, l.qo, l.qr, l.SONo, l.DueDate, l.Vendor, p.po_ord_bdat AS OrdDate
FROM l LEFT JOIN PORV p ON p.po_no = l.PONo WHERE l.qo > l.qr`, []);
  return (res?.data || []).map((r) => ({
    po: Number(r.PONo), so: Number(r.SONo), item: str(r.ItemId).replace(/^0+(?=\d)/, ''), desc1: str(r.Desc1), desc2: str(r.Desc2),
    ordered: Number(r.qo) || 0, open: Math.max(0, (Number(r.qo) || 0) - (Number(r.qr) || 0)), vendor: str(r.Vendor),
    orderDate: iso(dayOf(r.OrdDate)), dueDate: iso(dayOf(r.DueDate)),
  }));
}

export function registerCustomers(app) {
  const guard = requireRouteAccess(ROUTE);
  // Warm the data shortly after start-up so the first visitor doesn't wait for it.
  setTimeout(() => { dataset().catch(() => { /* retried on the first request */ }); }, 8000).unref?.();
  const send = (handler) => async (req, res) => {
    try {
      const ds = await dataset();
      const out = await handler(ds, req.query || {});
      if (out === null) return res.status(404).json({ error: 'not found' });
      if (out?.badRequest) return res.status(400).json({ error: out.badRequest });
      res.json({ ok: true, ...out });
    } catch (err) {
      res.status(502).json({ error: 'customer data unavailable', message: err.message });
    }
  };

  app.get('/api/customers/overview', guard, send((ds, q) => {
    if (!isDate(q.from) || !isDate(q.to) || q.from > q.to) return { badRequest: 'from / to must be YYYY-MM-DD dates' };
    return overview(ds, { from: q.from, to: q.to, store: storeOf(q.store), biz: flag(q.biz) });
  }));
  app.get('/api/customers/segments', guard, send((ds, q) => segments(ds, { store: storeOf(q.store), biz: flag(q.biz) })));
  app.get('/api/customers/segment', guard, send((ds, q) => {
    if (!SEGMENTS.some((s) => s.key === q.key)) return { badRequest: 'unknown group' };
    return segmentList(ds, { key: q.key, store: storeOf(q.store), biz: flag(q.biz) });
  }));
  app.get('/api/customers/winback', guard, send((ds, q) => winback(ds, {
    minSpend: intIn(q.minSpend, 0, 1_000_000, 3000), months: intIn(q.months, 1, 240, 12), maxMonths: intIn(q.maxMonths, 2, 600, 60),
    store: storeOf(q.store), biz: flag(q.biz),
  })));
  app.get('/api/customers/search', guard, send((ds, q) => ({ rows: search(ds, q.q) })));
  app.get('/api/customers/profile', guard, send(async (ds, q) => {
    const p = profile(ds, q.id);
    if (!p) return null;
    let openItems = []; let openItemsError = null;
    try { openItems = await openPoItems(ds.customers.get(str(q.id))); } catch (e) { openItemsError = e.message; }
    return { customer: p, openItems, openItemsError };
  }));
  // Item lines of one sale (net of adjustments), straight from the postings.
  app.get('/api/customers/sale-items', guard, async (req, res) => {
    const so = Number(req.query?.so);
    if (!Number.isInteger(so) || so <= 0) return res.status(400).json({ error: 'so must be a sale number' });
    try {
      const r = await runSql(`
SELECT wrt_so_dtl_seq AS seq, MAX(RTRIM(wrt_item_id)) AS item, MAX(RTRIM(wrt_desc)) AS d1, MAX(RTRIM(wrt_desc_2)) AS d2,
       SUM(wrt_qty_sld) AS qty, SUM(wrt_sls) AS amt
FROM SaleWRT WHERE wrt_so_no = ? GROUP BY wrt_so_dtl_seq ORDER BY wrt_so_dtl_seq`, [so]);
      const rows = (r?.data || [])
        .map((x) => ({ seq: Number(x.seq), item: str(x.item).replace(/^0+(?=\d)/, ''), desc1: str(x.d1), desc2: str(x.d2), qty: Number(x.qty) || 0, amount: money(x.amt) }))
        .filter((x) => x.qty !== 0 || x.amount !== 0);
      res.json({ ok: true, so, rows });
    } catch (err) {
      res.status(502).json({ error: 'sale items unavailable', message: err.message });
    }
  });
}
