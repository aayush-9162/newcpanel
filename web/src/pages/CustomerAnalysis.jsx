// Customer Analysis — who bought, who came back, who to win back.
//
// One page, answered by the server's in-memory customer model
// (server/src/customers.js — built from SaleWRT orders + CustMaster):
//   • a period summary (customers, new vs returning, repeat rate, spend) with the
//     same dates last year for comparison, and a month-by-month chart
//   • top customers of the period
//   • a win-back list — good customers who have gone quiet
//   • loyalty groups — everyone sorted by how recently / how often they buy
//   • search by name, phone, customer id or sale number
//   • a customer profile — contact details, every purchase with its items, and
//     their items still on open POs
// A purchase = an order whose net amount is above zero, dated by its first
// posting. Business / finance accounts are left out unless switched on.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Topbar } from '@/components/Topbar';
import { HeroBanner, STAT_PALETTE } from '@/components/HeroStat';
import { useCustomersQuery } from '@/lib/api';
import { fmtCurrency, fmtNumber, fmtCompactCurrency } from '@/lib/format';
import { cn } from '@/lib/cn';
import {
  Users, UserPlus, Repeat, Search, X, Phone, Mail, MapPin, ChevronRight, ChevronDown, ArrowLeft, Download, Crown,
  Building2, Package, ShoppingBag, CalendarDays, TrendingUp, TrendingDown, HeartHandshake, Wallet, Receipt, AlertTriangle, RefreshCw,
} from 'lucide-react';

// ── Dates & small formatters ─────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const fmtD = (s) => { const d = parseYmd(s); return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'; };
const monthsAgo = (s) => { const d = parseYmd(s); return d ? Math.max(0, Math.round((Date.now() - d.getTime()) / (30.44 * 86400000))) : null; };
// "3 months ago" / "2 yrs 4 mos ago"
const agoText = (m) => {
  if (m == null) return '';
  if (m < 1) return 'this month';
  if (m < 12) return `${m} month${m === 1 ? '' : 's'} ago`;
  const y = Math.floor(m / 12), r = m % 12;
  return `${y} yr${y === 1 ? '' : 's'}${r ? ` ${r} mo${r === 1 ? '' : 's'}` : ''} ago`;
};
const fmtPhone = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d; };
const pct = (n, digits = 1) => (n == null || Number.isNaN(Number(n)) ? '—' : `${Number(n).toFixed(digits)}%`);
const storeName = (pc) => (Number(pc) === 1 ? 'S1 · Arden' : Number(pc) === 2 ? 'S2 · Waynesville' : pc ? `Store ${pc}` : '');
const initialsOf = (name) => String(name || '').split(/[\s,]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

const PERIODS = {
  month: { label: 'This month', range: (t) => [new Date(t.getFullYear(), t.getMonth(), 1), t] },
  '3m':  { label: 'Last 3 months', range: (t) => [new Date(t.getFullYear(), t.getMonth() - 3, t.getDate() + 1), t] },
  ytd:   { label: 'This year', range: (t) => [new Date(t.getFullYear(), 0, 1), t] },
  '12m': { label: 'Last 12 months', range: (t) => [new Date(t.getFullYear() - 1, t.getMonth(), t.getDate() + 1), t] },
  ly:    { label: 'Last year', range: (t) => [new Date(t.getFullYear() - 1, 0, 1), new Date(t.getFullYear() - 1, 11, 31)] },
  custom: { label: 'Custom dates' },
};
const STORES = { all: 'All stores', 1: 'S1 · Arden', 2: 'S2 · Waynesville' };

// Loyalty groups — colours and icons (rules come from the server).
const SEG_STYLE = {
  best:     { accent: 'emerald', icon: Crown,          chip: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-200', bar: 'bg-emerald-500' },
  regular:  { accent: 'sky',     icon: Repeat,         chip: 'bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-200',                 bar: 'bg-sky-500' },
  new:      { accent: 'violet',  icon: UserPlus,       chip: 'bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-200',     bar: 'bg-violet-500' },
  onetime:  { accent: 'amber',   icon: ShoppingBag,    chip: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200',         bar: 'bg-amber-500' },
  slipping: { accent: 'rose',    icon: HeartHandshake, chip: 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-200',             bar: 'bg-rose-500' },
  lost:     { accent: 'primary', icon: Users,          chip: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200',            bar: 'bg-slate-400' },
};
const SEG_LABEL = { best: 'Best', regular: 'Regular', new: 'New', onetime: 'One-time', slipping: 'Slipping', lost: 'Lost' };

// ── Small shared pieces ──────────────────────────────────────────────────────
function Loading({ text = 'Loading…' }) {
  return (
    <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-fg">
      <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" /> {text}
    </div>
  );
}
function ErrorNote({ error, onRetry }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-700 dark:text-amber-300">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="font-semibold">Couldn't load the customer data.</div>
        <div className="mt-0.5 break-words text-xs">{error?.message || 'Unknown error'}</div>
      </div>
      {onRetry && <button type="button" onClick={onRetry} className="shrink-0 rounded-lg border border-amber-500/40 px-2.5 py-1 text-xs font-semibold hover:bg-amber-500/10">Try again</button>}
    </div>
  );
}
function SegBadge({ seg }) {
  const s = SEG_STYLE[seg]; if (!s) return null;
  const Icon = s.icon;
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] font-bold', s.chip)}><Icon size={10} /> {SEG_LABEL[seg] || seg}</span>;
}
const BizBadge = () => (
  <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-200"
    title="Looks like a company, finance provider or trade account"><Building2 size={10} /> Business</span>
);
// Change against last year: ▲ 12.4% (green) / ▼ 3.1% (red).
function Delta({ now, before, points = false }) {
  const a = Number(now), b = Number(before);
  if (!Number.isFinite(a) || !Number.isFinite(b) || (!points && b === 0)) return null;
  const diff = points ? a - b : ((a - b) / Math.abs(b)) * 100;
  if (!Number.isFinite(diff) || Math.abs(diff) < 0.05) return <span className="text-[10px] font-semibold text-muted-fg">same as last year</span>;
  const up = diff > 0; const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-[10px] font-bold', up ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300')}
      title="Compared with the same dates last year">
      <Icon size={11} /> {Math.abs(diff).toFixed(1)}{points ? ' pts' : '%'} vs last year
    </span>
  );
}

// CSV download of a customer list (name, contact, history).
function downloadCsv(rows, filename) {
  try {
    const cols = [['name', 'Customer'], ['phone', 'Phone'], ['email', 'Email'], ['city', 'City'], ['state', 'State'], ['lifeOrders', 'Purchases'],
      ['lifeSpend', 'Lifetime spend'], ['first', 'First purchase'], ['last', 'Last purchase'], ['salesperson', 'Last salesperson']];
    const esc = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const csv = [cols.map((c) => esc(c[1])).join(','), ...rows.map((r) => cols.map((c) => esc(r[c[0]])).join(','))].join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: filename });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { /* the download is best-effort */ }
}

// ── Customer table (top customers, win-back, a loyalty group) ────────────────
const LIST_GRID = 'md:grid-cols-[28px_minmax(0,1.5fr)_minmax(0,1.1fr)_70px_104px_128px_14px]';
function CustomerTable({ rows, onOpen, mode = 'life', start = 0 }) {
  const th = 'text-[10px] font-bold uppercase tracking-wider text-muted-fg';
  const period = mode === 'period';
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      <div className={cn('hidden gap-x-3 border-b border-border bg-muted/50 px-4 py-2 md:grid', LIST_GRID)}>
        <span className={th}>#</span>
        <span className={th}>Customer</span>
        <span className={th}>Contact</span>
        <span className={cn(th, 'text-right')}>{period ? 'Orders' : 'Purchases'}</span>
        <span className={cn(th, 'text-right')}>{period ? 'Spent in period' : 'Lifetime spend'}</span>
        <span className={th}>Last purchase</span>
        <span />
      </div>
      <div className="divide-y divide-border/60">
        {rows.map((r, i) => {
          const open = () => onOpen(r.id);
          const m = monthsAgo(r.last);
          return (
            <div key={r.id} role="button" tabIndex={0} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
              className={cn('group grid cursor-pointer grid-cols-1 gap-x-3 gap-y-1 px-4 py-2 transition hover:bg-muted/50 focus:outline-none focus-visible:bg-muted/60 md:items-center', LIST_GRID)}>
              <span className="hidden text-[11px] font-bold tabular-nums text-muted-fg md:block">{start + i + 1}</span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-[13px] font-bold">{r.name}</span>
                  {period && (r.isNew
                    ? <span className="rounded-md bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-700 dark:bg-violet-900/50 dark:text-violet-200">New</span>
                    : <span className="rounded-md bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-200">Returning</span>)}
                  {!period && <SegBadge seg={r.seg} />}
                  {r.biz && <BizBadge />}
                </div>
                <div className="truncate text-[11px] text-muted-fg">
                  {[r.city && `${r.city}${r.state ? `, ${r.state}` : ''}`, r.salesperson && `Sold by ${r.salesperson}`].filter(Boolean).join(' · ') || '—'}
                </div>
              </div>
              <div className="min-w-0 text-[11px] leading-snug">
                {r.phone ? <div className="truncate font-semibold tabular-nums text-fg/85">{fmtPhone(r.phone)}</div> : <div className="text-muted-fg">No phone</div>}
                {r.email && <div className="truncate text-muted-fg" title={r.email}>{r.email}</div>}
              </div>
              <div className="text-[12px] tabular-nums md:text-right">
                <b>{fmtNumber(period ? r.orders : r.lifeOrders)}</b>
                {period && r.lifeOrders > r.orders && <div className="text-[10px] text-muted-fg">{fmtNumber(r.lifeOrders)} ever</div>}
              </div>
              <div className="text-[12px] tabular-nums md:text-right">
                <b className="text-[13px]">{fmtCurrency(period ? r.spend : r.lifeSpend)}</b>
                {period && r.lifeSpend > r.spend + 1 && <div className="text-[10px] text-muted-fg">{fmtCurrency(r.lifeSpend)} ever</div>}
              </div>
              <div className="text-[12px]">
                <div className="font-semibold">{fmtD(r.last)}</div>
                <div className="text-[11px] text-muted-fg">{agoText(m)}</div>
              </div>
              <ChevronRight size={15} className="hidden text-muted-fg transition group-hover:translate-x-0.5 group-hover:text-primary md:block" />
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── New vs returning, month by month ─────────────────────────────────────────
function MonthChart({ months }) {
  const max = Math.max(1, ...months.map((m) => (m.newCustomers || 0) + (m.returning || 0)));
  const label = (ym) => { const d = parseYmd(`${ym}-01`); return d ? d.toLocaleDateString('en-US', { month: 'short' }) : ym; };
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[11px] font-bold uppercase tracking-wider text-muted-fg">Customers buying each month</div>
        <div className="flex items-center gap-3 text-[11px] font-semibold text-fg/80">
          <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-violet-500" /> New</span>
          <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Returning</span>
        </div>
      </div>
      <div className="mt-3 flex items-end gap-1.5 overflow-x-auto pb-1" style={{ minHeight: 168 }}>
        {months.map((m) => {
          const n = m.newCustomers || 0, r = m.returning || 0, total = n + r;
          const h = (v) => `${Math.max(v ? 3 : 0, (v / max) * 120)}px`;
          return (
            <div key={m.ym} className="flex min-w-[30px] flex-1 flex-col items-center gap-1"
              title={`${label(m.ym)} ${m.ym.slice(0, 4)}: ${fmtNumber(total)} customers — ${fmtNumber(n)} new, ${fmtNumber(r)} returning · ${fmtCurrency(m.revenue)}`}>
              <span className="text-[10px] font-bold tabular-nums text-fg/80">{fmtNumber(total)}</span>
              <div className="flex w-full max-w-[46px] flex-col gap-[2px]">
                <div className="w-full rounded-t-md bg-violet-500 transition-all" style={{ height: h(n) }} />
                <div className="w-full rounded-b-sm bg-emerald-500 transition-all" style={{ height: h(r) }} />
              </div>
              <span className="text-[10px] font-semibold text-muted-fg">{label(m.ym)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Search box with results dropdown ─────────────────────────────────────────
function CustomerSearch({ onOpen }) {
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  // Wait for a short pause in typing before asking the server.
  useEffect(() => { const t = setTimeout(() => setTerm(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    const onDoc = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  const res = useCustomersQuery('search', { q: term }, { enabled: term.length >= 2, retry: 0 });
  const rows = Array.isArray(res.data?.rows) ? res.data.rows : [];
  const pick = (id) => { setOpen(false); setQ(''); onOpen(id); };
  return (
    <div ref={box} className="relative w-full sm:w-72">
      <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-fg" />
      <input value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
        placeholder="Find a customer — name, phone, sale #"
        className="w-full rounded-lg border border-violet-500/25 bg-white/80 py-1.5 pl-8 pr-7 text-xs outline-none transition focus:border-violet-500/60 dark:bg-white/5" />
      {q && (
        <button type="button" onClick={() => { setQ(''); setOpen(false); }} aria-label="Clear search"
          className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded-full text-muted-fg hover:bg-muted hover:text-fg"><X size={12} /></button>
      )}
      {open && term.length >= 2 && (
        <div className="absolute right-0 top-full z-30 mt-1 max-h-96 w-full min-w-[320px] overflow-y-auto rounded-xl border border-border bg-card p-1 shadow-xl">
          {res.isLoading ? <div className="px-3 py-3 text-xs text-muted-fg">Searching…</div>
            : res.error ? <div className="px-3 py-3 text-xs text-amber-700 dark:text-amber-300">Search isn't available: {res.error.message}</div>
            : rows.length === 0 ? <div className="px-3 py-3 text-xs text-muted-fg">No customer matches “{term}”.</div>
            : rows.map((r) => (
              <button key={r.id} type="button" onClick={() => pick(r.id)}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-muted">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-violet-500 to-purple-500 text-[11px] font-extrabold text-white">{initialsOf(r.name)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-bold">{r.name}</span>
                  <span className="block truncate text-[11px] text-muted-fg">
                    {[r.city, r.phone && fmtPhone(r.phone)].filter(Boolean).join(' · ') || '—'}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-[12px] font-bold tabular-nums">{fmtCurrency(r.lifeSpend)}</span>
                  <span className="block text-[10px] text-muted-fg">{fmtNumber(r.lifeOrders)} purchase{r.lifeOrders === 1 ? '' : 's'} · {fmtD(r.last)}</span>
                </span>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}

// ── Win back ─────────────────────────────────────────────────────────────────
function WinBack({ store, biz, onOpen }) {
  const [minSpend, setMinSpend] = useState(3000);
  const [months, setMonths] = useState(12);
  const q = useCustomersQuery('winback', { minSpend, months, store, biz: biz ? 1 : 0 });
  const d = q.data || {};
  const rows = Array.isArray(d.rows) ? d.rows : [];
  const sel = 'rounded-lg border border-border bg-card px-2 py-1.5 text-xs font-semibold text-fg outline-none focus:border-primary/50';
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-card px-4 py-3 shadow-sm">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-rose-500 to-rose-600 text-white shadow-sm"><HeartHandshake size={17} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-extrabold">Good customers who have gone quiet</div>
          <div className="text-[12px] text-muted-fg">
            {q.isLoading ? 'Loading…' : (
              <>
                <b className="text-fg/85">{fmtNumber(d.count)}</b> customer{d.count === 1 ? '' : 's'} · <b className="text-fg/85">{fmtCompactCurrency(d.spend)}</b> spent in total
                {' '}· {fmtNumber(d.withPhone)} with a phone · {fmtNumber(d.withEmail)} with an email
              </>
            )}
          </div>
        </div>
        <label className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-fg">Spent at least
          <select value={minSpend} onChange={(e) => setMinSpend(Number(e.target.value))} className={sel}>
            {[1000, 2000, 3000, 5000, 10000].map((v) => <option key={v} value={v}>{fmtCurrency(v)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-fg">No purchase for over
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))} className={sel}>
            {[6, 12, 18, 24, 36].map((v) => <option key={v} value={v}>{v} months</option>)}
          </select>
        </label>
        <button type="button" disabled={!rows.length} onClick={() => downloadCsv(rows, `win-back-${minSpend}-${months}m.csv`)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-primary transition hover:bg-muted disabled:opacity-50">
          <Download size={13} /> Download list
        </button>
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorNote error={q.error} onRetry={() => q.refetch()} />
        : rows.length === 0 ? <div className="rounded-xl border border-border bg-card py-12 text-center text-sm text-muted-fg">Nobody matches these settings.</div>
        : (
          <>
            <CustomerTable rows={rows} onOpen={onOpen} />
            {d.count > rows.length && <div className="px-1 text-[12px] text-muted-fg">Showing the top {fmtNumber(rows.length)} by lifetime spend, of {fmtNumber(d.count)}. Raise the amount to narrow the list.</div>}
          </>
        )}
    </div>
  );
}

// ── Loyalty groups ───────────────────────────────────────────────────────────
function LoyaltyGroups({ store, biz, onOpen }) {
  const [active, setActive] = useState('best');
  const q = useCustomersQuery('segments', { store, biz: biz ? 1 : 0 });
  const listQ = useCustomersQuery('segment', { key: active, store, biz: biz ? 1 : 0 });
  const groups = Array.isArray(q.data?.groups) ? q.data.groups : [];
  const rows = Array.isArray(listQ.data?.rows) ? listQ.data.rows : [];
  const cur = groups.find((g) => g.key === active);
  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorNote error={q.error} onRetry={() => q.refetch()} />;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {groups.map((g) => {
          const s = SEG_STYLE[g.key] || SEG_STYLE.lost; const p = STAT_PALETTE[s.accent] || STAT_PALETTE.primary; const Icon = s.icon; const on = active === g.key;
          return (
            <button key={g.key} type="button" onClick={() => setActive(g.key)} aria-pressed={on} title={g.rule}
              className={cn('group relative overflow-hidden rounded-2xl border bg-card p-3 text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg',
                on ? cn(p.border, 'ring-2 ring-primary/50') : 'border-border')}>
              <div className={cn('pointer-events-none absolute inset-0 bg-gradient-to-br opacity-70', p.surface)} />
              <div className="relative">
                <div className="flex items-center gap-2">
                  <span className={cn('grid h-7 w-7 place-items-center rounded-lg text-white shadow-sm', p.iconBg)}><Icon size={14} /></span>
                  <span className="text-[12px] font-extrabold">{g.label}</span>
                </div>
                <div className="mt-2 text-2xl font-extrabold leading-none tabular-nums">{fmtNumber(g.customers)}</div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-black/[0.08] dark:bg-white/10">
                  <div className={cn('h-full rounded-full', s.bar)} style={{ width: `${Math.max(g.customers ? 2 : 0, Math.min(100, g.share || 0))}%` }} />
                </div>
                <div className="mt-1 text-[10px] font-semibold text-muted-fg">{pct(g.share)} of customers</div>
                <div className="mt-1.5 text-[11px] text-fg/80"><b>{fmtCompactCurrency(g.spend)}</b> spent · {g.avgSpend != null ? fmtCurrency(g.avgSpend) : '—'} each</div>
              </div>
            </button>
          );
        })}
      </div>
      {cur && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[12px] text-muted-fg">
          <span><b className="text-fg/85">{cur.label}</b> — {cur.rule}.</span>
          <button type="button" disabled={!rows.length} onClick={() => downloadCsv(rows, `customers-${active}.csv`)}
            className="inline-flex items-center gap-1 font-semibold text-primary hover:underline disabled:opacity-50"><Download size={12} /> Download list</button>
        </div>
      )}
      {listQ.isLoading ? <Loading /> : listQ.error ? <ErrorNote error={listQ.error} onRetry={() => listQ.refetch()} />
        : rows.length === 0 ? <div className="rounded-xl border border-border bg-card py-12 text-center text-sm text-muted-fg">No customers in this group.</div>
        : (
          <>
            <CustomerTable rows={rows} onOpen={onOpen} />
            {listQ.data?.count > rows.length && <div className="px-1 text-[12px] text-muted-fg">Showing the top {fmtNumber(rows.length)} by lifetime spend, of {fmtNumber(listQ.data.count)}.</div>}
          </>
        )}
    </div>
  );
}

// ── One sale's item lines (loaded when the sale is opened) ───────────────────
function SaleItems({ so }) {
  const q = useCustomersQuery('sale-items', { so }, { retry: 0 });
  const rows = Array.isArray(q.data?.rows) ? q.data.rows : [];
  if (q.isLoading) return <div className="px-4 py-3 text-[12px] text-muted-fg">Loading items…</div>;
  if (q.error) return <div className="px-4 py-3 text-[12px] text-amber-700 dark:text-amber-300">Couldn't load the items: {q.error.message}</div>;
  if (!rows.length) return <div className="px-4 py-3 text-[12px] text-muted-fg">No item lines recorded for this sale.</div>;
  return (
    <ul className="divide-y divide-border/50 bg-muted/30">
      {rows.map((r) => (
        <li key={r.seq} className="flex items-start gap-3 px-4 py-2 pl-11 text-[12px]">
          <span className="mt-0.5 grid h-5 min-w-[24px] shrink-0 place-items-center rounded bg-card px-1 text-[11px] font-bold tabular-nums ring-1 ring-border" title="Quantity">{fmtNumber(r.qty)}</span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold leading-snug">{r.desc2 || r.desc1 || r.item}</span>
            <span className="block text-[11px] text-muted-fg">{r.desc2 ? r.desc1 : ''}{r.item && <>{r.desc2 && r.desc1 ? ' · ' : ''}<span className="font-mono">#{r.item}</span></>}</span>
          </span>
          <span className={cn('shrink-0 font-bold tabular-nums', r.amount < 0 && 'text-rose-600 dark:text-rose-300')}>{fmtCurrency(r.amount, true)}</span>
        </li>
      ))}
    </ul>
  );
}

// ── Customer profile ─────────────────────────────────────────────────────────
function CustomerProfile({ id, onBack }) {
  const q = useCustomersQuery('profile', { id });
  const [openSale, setOpenSale] = useState(null);
  const [showAll, setShowAll] = useState(false);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onBack(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onBack]);

  const back = (
    <button type="button" onClick={onBack} title="Back (Esc)"
      className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-semibold text-fg/80 shadow-sm transition hover:bg-muted hover:text-fg">
      <ArrowLeft size={16} /> Back to customers
    </button>
  );
  if (q.isLoading) return <div className="flex flex-col gap-3">{back}<Loading text="Loading customer…" /></div>;
  if (q.error) return <div className="flex flex-col gap-3">{back}<ErrorNote error={q.error} onRetry={() => q.refetch()} /></div>;
  const c = q.data?.customer;
  if (!c) return <div className="flex flex-col gap-3">{back}<div className="rounded-xl border border-border bg-card py-12 text-center text-sm text-muted-fg">Customer not found.</div></div>;

  const orders = Array.isArray(c.orders) ? c.orders : [];
  const shownOrders = showAll ? orders : orders.slice(0, 15);
  const openItems = Array.isArray(q.data?.openItems) ? q.data.openItems : [];
  const years = Array.isArray(c.byYear) ? c.byYear : [];
  const maxYear = Math.max(1, ...years.map((y) => y.spend || 0));
  const address = [c.street, [c.city, c.state].filter(Boolean).join(', '), c.zip].filter(Boolean).join(' · ');
  const stat = (label, value, sub, Icon, accent) => {
    const p = STAT_PALETTE[accent] || STAT_PALETTE.primary;
    return (
      <div className={cn('relative overflow-hidden rounded-2xl border bg-card p-3', p.border)}>
        <div className={cn('pointer-events-none absolute inset-0 bg-gradient-to-br opacity-70', p.surface)} />
        <div className="relative">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-muted-fg">
            <span className={cn('grid h-5 w-5 place-items-center rounded-md text-white', p.iconBg)}><Icon size={11} /></span>{label}
          </div>
          <div className="mt-1.5 truncate text-xl font-extrabold leading-none tabular-nums">{value}</div>
          {sub && <div className="mt-1 truncate text-[11px] text-muted-fg">{sub}</div>}
        </div>
      </div>
    );
  };
  const contact = 'inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-[12px] font-semibold text-fg/85';

  return (
    <div className="flex flex-col gap-3">
      {back}

      {/* Who */}
      <div className="relative overflow-hidden rounded-2xl border border-violet-500/40 bg-card shadow-[0_8px_30px_-12px_rgba(139,92,246,0.45)]">
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-violet-500/20 via-violet-500/10 to-transparent opacity-90" />
        <div className="relative flex flex-wrap items-center gap-4 p-5">
          <span className="grid h-14 w-14 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-violet-500 to-purple-500 text-lg font-extrabold text-white shadow-xl ring-4 ring-violet-500/30">{initialsOf(c.name)}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-2xl font-extrabold tracking-tight">{c.name}</h2>
              <SegBadge seg={c.seg} />
              {c.biz && <BizBadge />}
            </div>
            <div className="mt-0.5 text-[12px] text-muted-fg">
              Customer since <b className="text-fg/85">{fmtD(c.first)}</b>
              {c.salesperson && <> · last sold by <b className="text-fg/85">{c.salesperson}</b></>}
              {c.store ? <> · {storeName(c.store)}</> : null}
            </div>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {c.phone ? <a href={`tel:${c.phone}`} className={cn(contact, 'hover:border-primary/50')}><Phone size={12} className="text-violet-600 dark:text-violet-300" /> {fmtPhone(c.phone)}</a>
                : <span className={cn(contact, 'text-muted-fg')}><Phone size={12} /> No phone on file</span>}
              {c.phone2 && c.phone2 !== c.phone && <a href={`tel:${c.phone2}`} className={cn(contact, 'hover:border-primary/50')}><Phone size={12} className="text-violet-600 dark:text-violet-300" /> {fmtPhone(c.phone2)}</a>}
              {c.email ? <a href={`mailto:${c.email}`} className={cn(contact, 'hover:border-primary/50')}><Mail size={12} className="text-violet-600 dark:text-violet-300" /> {c.email}</a>
                : <span className={cn(contact, 'text-muted-fg')}><Mail size={12} /> No email on file</span>}
              {address && <span className={contact}><MapPin size={12} className="text-violet-600 dark:text-violet-300" /> {address}</span>}
            </div>
          </div>
        </div>
      </div>

      {/* Numbers */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {stat('Lifetime spend', fmtCurrency(c.lifeSpend), `${fmtNumber(c.lifeOrders)} purchase${c.lifeOrders === 1 ? '' : 's'}`, Wallet, 'emerald')}
        {stat('Average purchase', c.avgOrder != null ? fmtCurrency(c.avgOrder) : '—', 'per purchase', Receipt, 'sky')}
        {stat('Last purchase', fmtD(c.last), agoText(c.quietMonths), CalendarDays, c.quietMonths > 24 ? 'rose' : 'amber')}
        {stat('On order now', fmtNumber(openItems.reduce((t, x) => t + (x.open || 0), 0)), openItems.length ? `${openItems.length} item${openItems.length === 1 ? '' : 's'} on open POs` : 'nothing waiting on a PO', Package, 'violet')}
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          {/* Spend by year */}
          {years.length > 0 && (
            <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted-fg">Spend by year</div>
              <div className="mt-3 space-y-1.5">
                {[...years].reverse().map((y) => (
                  <div key={y.year} className="flex items-center gap-2 text-[12px]" title={`${y.year}: ${fmtCurrency(y.spend, true)}`}>
                    <span className="w-9 shrink-0 font-semibold tabular-nums text-muted-fg">{y.year}</span>
                    <div className="h-3.5 flex-1 overflow-hidden rounded bg-black/[0.06] dark:bg-white/10">
                      <div className="h-full rounded bg-violet-500" style={{ width: `${Math.max(2, ((y.spend || 0) / maxYear) * 100)}%` }} />
                    </div>
                    <span className="w-20 shrink-0 text-right font-bold tabular-nums">{fmtCurrency(y.spend)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Items still on open POs */}
          <div className="rounded-xl border border-border bg-card shadow-sm">
            <div className="flex items-center gap-1.5 border-b border-border px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-muted-fg">
              <Package size={13} /> Items on open POs
              {openItems.length > 0 && <span className="rounded-full bg-muted px-1.5 tabular-nums">{openItems.length}</span>}
            </div>
            {q.data?.openItemsError ? (
              <div className="px-4 py-3 text-[12px] text-amber-700 dark:text-amber-300">Couldn't check open POs: {q.data.openItemsError}</div>
            ) : openItems.length === 0 ? (
              <div className="px-4 py-3 text-[12px] text-muted-fg">Nothing for this customer is waiting on a PO.</div>
            ) : (
              <ul className="divide-y divide-border/60">
                {openItems.map((x, i) => (
                  <li key={`${x.po}-${i}`} className="flex gap-3 px-4 py-2.5 text-[12px]">
                    <div className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-lg bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200" title={`${x.open} still open of ${x.ordered} ordered`}>
                      <span className="text-base font-extrabold leading-none tabular-nums">{fmtNumber(x.open)}</span>
                      <span className="text-[9px] font-semibold">of {fmtNumber(x.ordered)}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold leading-snug">{x.desc2 || x.desc1 || x.item}</div>
                      <div className="text-[11px] text-muted-fg">PO {x.po}{x.vendor ? ` · ${x.vendor}` : ''} · Sale {x.so}</div>
                      <div className="text-[11px] text-muted-fg">
                        Ordered <b className="text-fg/85">{fmtD(x.orderDate)}</b> · due <b className="text-fg/85">{fmtD(x.dueDate)}</b>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Purchases */}
        <div className="min-w-0 rounded-xl border border-border bg-card shadow-sm">
          <div className="flex items-center gap-1.5 border-b border-border px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-muted-fg">
            <ShoppingBag size={13} /> Purchases
            <span className="rounded-full bg-muted px-1.5 tabular-nums">{orders.length}</span>
            <span className="ml-auto font-medium normal-case tracking-normal">click a sale to see its items</span>
          </div>
          {orders.length === 0 ? <div className="px-4 py-3 text-[12px] text-muted-fg">No sales on file.</div> : (
            <div className="divide-y divide-border/60">
              {shownOrders.map((o) => {
                const on = openSale === o.so;
                return (
                  <div key={o.so}>
                    <button type="button" onClick={() => setOpenSale(on ? null : o.so)} aria-expanded={on}
                      className="flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-muted/50">
                      <ChevronDown size={15} className={cn('shrink-0 text-muted-fg transition-transform', on && 'rotate-180 text-primary')} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-bold">{fmtD(o.date)} <span className="ml-1 text-[11px] font-medium text-muted-fg">Sale {o.so}</span></span>
                        <span className="block truncate text-[11px] text-muted-fg">{[storeName(o.store), o.salesperson && `Sold by ${o.salesperson}`].filter(Boolean).join(' · ') || '—'}</span>
                      </span>
                      {!o.counted && <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-bold text-muted-fg" title="Net amount is zero or negative — a return, cancellation or $0 ticket. Not counted as a purchase.">Return / no sale</span>}
                      <span className={cn('shrink-0 text-sm font-extrabold tabular-nums', o.amount < 0 && 'text-rose-600 dark:text-rose-300')}>{fmtCurrency(o.amount, true)}</span>
                    </button>
                    {on && <SaleItems so={o.so} />}
                  </div>
                );
              })}
            </div>
          )}
          {orders.length > 15 && (
            <button type="button" onClick={() => setShowAll((v) => !v)}
              className="flex w-full items-center justify-center gap-1 border-t border-border bg-muted/30 px-4 py-2 text-xs font-semibold text-primary transition hover:bg-muted">
              {showAll ? 'Show fewer' : `Show all ${fmtNumber(orders.length)} sales`} <ChevronDown size={13} className={cn('transition-transform', showAll && 'rotate-180')} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
const TABS = { overview: 'Top customers', winback: 'Win back', groups: 'Loyalty groups' };

export default function CustomerAnalysis() {
  const qc = useQueryClient();
  const today = useMemo(() => { const t = new Date(); t.setHours(0, 0, 0, 0); return t; }, []);
  const [period, setPeriod] = useState('ytd');
  const [custom, setCustom] = useState(() => ({ from: ymd(new Date(today.getFullYear(), 0, 1)), to: ymd(today) }));
  const [store, setStore] = useState('all');
  const [biz, setBiz] = useState(false);
  const [tab, setTab] = useState('overview');
  const [profileId, setProfileId] = useState(null);
  const rootRef = useRef(null);
  const listScroll = useRef(0);
  const scroller = () => rootRef.current?.closest('main') || null;
  const openProfile = (id) => {
    if (!profileId) listScroll.current = scroller()?.scrollTop || 0;
    setProfileId(id);
    requestAnimationFrame(() => scroller()?.scrollTo({ top: 0 }));
  };
  const closeProfile = () => {
    setProfileId(null);
    requestAnimationFrame(() => scroller()?.scrollTo({ top: listScroll.current }));
  };

  const { from, to } = useMemo(() => {
    if (period === 'custom') {
      const ok = /^\d{4}-\d{2}-\d{2}$/;
      const f = ok.test(custom.from) ? custom.from : ymd(today), t = ok.test(custom.to) ? custom.to : ymd(today);
      return f <= t ? { from: f, to: t } : { from: t, to: f };
    }
    const [a, b] = (PERIODS[period] || PERIODS.ytd).range(today);
    return { from: ymd(a), to: ymd(b) };
  }, [period, custom, today]);

  const q = useCustomersQuery('overview', { from, to, store, biz: biz ? 1 : 0 });
  const d = q.data || {};
  const cur = d.current || {};
  const ly = d.lastYear || {};
  const top = Array.isArray(d.top) ? d.top : [];
  const months = Array.isArray(d.byMonth) ? d.byMonth : [];
  const periodLabel = period === 'custom' ? `${fmtD(from)} – ${fmtD(to)}` : PERIODS[period].label;
  const refresh = () => qc.invalidateQueries({ queryKey: ['customers'] });

  const ctl = 'rounded-lg border border-violet-500/25 bg-white/80 text-xs font-semibold text-fg outline-none transition focus:border-violet-500/60 dark:bg-white/5';
  const chip = (label, value, sub, Icon, tone, delta) => (
    <div className="rounded-xl border border-violet-500/20 bg-white/60 px-3 py-2 dark:bg-white/5">
      <div className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-wider text-muted-fg">
        <span className={cn('grid h-4 w-4 place-items-center rounded text-white', tone)}><Icon size={9} strokeWidth={2.5} /></span>
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1.5 truncate text-xl font-extrabold leading-none tabular-nums">{q.isLoading ? '…' : value}</div>
      <div className="mt-1 truncate text-[11px] text-muted-fg">{sub}</div>
      {delta && <div className="mt-0.5">{delta}</div>}
    </div>
  );

  return (
    <>
      <Topbar title="Customer Analysis" subtitle={profileId ? 'Customer profile' : `${periodLabel} · ${STORES[store]}`} />
      <div ref={rootRef} className="flex flex-1 flex-col gap-3 bg-bg p-4">
        {profileId ? <CustomerProfile id={profileId} onBack={closeProfile} /> : (
          <>
            <HeroBanner icon={Users} decorIcon={HeartHandshake} accent="violet">
              <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-widest text-violet-700 dark:text-violet-300">Customers · {periodLabel}</div>
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <span className="text-4xl font-extrabold leading-none tabular-nums tracking-tight text-violet-700 dark:text-violet-200">{q.isLoading ? '…' : fmtNumber(cur.customers)}</span>
                    <span className="text-sm font-semibold text-fg/80">customers bought</span>
                    {!q.isLoading && <Delta now={cur.customers} before={ly.customers} />}
                  </div>
                  <div className="mt-1 text-[12px] text-muted-fg">{fmtD(from)} – {fmtD(to)} · {STORES[store]}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <CustomerSearch onOpen={openProfile} />
                  <select value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Period" className={cn(ctl, 'px-2 py-1.5')}>
                    {Object.entries(PERIODS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
                  </select>
                  <select value={store} onChange={(e) => setStore(e.target.value)} aria-label="Store" className={cn(ctl, 'px-2 py-1.5')}>
                    {Object.entries(STORES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  </select>
                  <button type="button" onClick={refresh} aria-label="Reload" title="Reload the customer data"
                    className={cn(ctl, 'grid h-8 w-8 place-items-center text-violet-600 hover:bg-white dark:text-violet-300')}>
                    <RefreshCw size={13} className={cn(q.isFetching && 'animate-spin')} />
                  </button>
                </div>
              </div>
              {period === 'custom' && (
                <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] font-semibold text-muted-fg">
                  From <input type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} className={cn(ctl, 'px-2 py-1')} />
                  to <input type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} className={cn(ctl, 'px-2 py-1')} />
                </div>
              )}
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                {chip('New customers', fmtNumber(cur.newCustomers), `${fmtCompactCurrency(cur.newRevenue)} spent`, UserPlus, 'bg-violet-500', <Delta now={cur.newCustomers} before={ly.newCustomers} />)}
                {chip('Returning', fmtNumber(cur.returning), `${fmtCompactCurrency(cur.returningRevenue)} spent`, Repeat, 'bg-emerald-500', <Delta now={cur.returning} before={ly.returning} />)}
                {chip('Repeat rate', pct(cur.repeatRate), 'of buyers had bought before', HeartHandshake, 'bg-rose-500', <Delta now={cur.repeatRate} before={ly.repeatRate} points />)}
                {chip('Spend / customer', cur.avgSpend != null ? fmtCurrency(cur.avgSpend) : '—', 'average in the period', Wallet, 'bg-sky-500', <Delta now={cur.avgSpend} before={ly.avgSpend} />)}
                {chip('Orders / customer', cur.avgOrders != null ? Number(cur.avgOrders).toFixed(2) : '—', `${fmtNumber(cur.orders)} orders`, Receipt, 'bg-amber-500', <Delta now={cur.avgOrders} before={ly.avgOrders} />)}
                {chip('Total spent', fmtCompactCurrency(cur.revenue), 'by these customers', ShoppingBag, 'bg-emerald-600', <Delta now={cur.revenue} before={ly.revenue} />)}
              </div>
            </HeroBanner>

            {/* Tabs + the business-accounts switch */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl border border-border bg-card p-1 shadow-sm" role="tablist">
                {Object.entries(TABS).map(([k, label]) => (
                  <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                    className={cn('rounded-lg px-3.5 py-1.5 text-sm font-semibold transition', tab === k ? 'bg-primary text-primary-fg shadow-sm' : 'text-muted-fg hover:bg-muted hover:text-fg')}>
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => setBiz((v) => !v)} aria-pressed={biz}
                title="Companies, finance providers and trade accounts (by name, or 20+ orders)"
                className={cn('ml-auto inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition',
                  biz ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card text-fg/80 hover:bg-muted')}>
                <Building2 size={13} />
                {biz ? 'Business accounts included' : `Business accounts hidden${d.hiddenBusiness ? ` (${fmtNumber(d.hiddenBusiness)})` : ''}`}
                <span className="text-primary">{biz ? '· Hide' : '· Show'}</span>
              </button>
            </div>

            {tab === 'overview' && (
              q.isLoading ? <Loading text="Loading customers… the first load can take a little while." />
                : q.error ? <ErrorNote error={q.error} onRetry={() => q.refetch()} />
                : (
                  <>
                    {months.length > 1 && <MonthChart months={months} />}
                    <div className="flex items-center justify-between px-1 text-[12px] text-muted-fg">
                      <span><b className="text-fg/85">Top customers</b> — by what they spent in this period</span>
                      <button type="button" disabled={!top.length} onClick={() => downloadCsv(top, `top-customers-${from}-to-${to}.csv`)}
                        className="inline-flex items-center gap-1 font-semibold text-primary hover:underline disabled:opacity-50"><Download size={12} /> Download list</button>
                    </div>
                    {top.length === 0
                      ? <div className="rounded-xl border border-border bg-card py-12 text-center text-sm text-muted-fg">No customers bought in this period.</div>
                      : <CustomerTable rows={top} onOpen={openProfile} mode="period" />}
                    {cur.customers > top.length && <div className="px-1 text-[12px] text-muted-fg">Showing the top {fmtNumber(top.length)} of {fmtNumber(cur.customers)} customers.</div>}
                  </>
                )
            )}
            {tab === 'winback' && <WinBack store={store} biz={biz} onOpen={openProfile} />}
            {tab === 'groups' && <LoyaltyGroups store={store} biz={biz} onOpen={openProfile} />}
          </>
        )}
      </div>
    </>
  );
}
