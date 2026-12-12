// User Visits — who used CFC Hub, how often, and what they opened.
// Opened from the User Management header (same access as that page).
//
// The server keeps a log of page opens (server/src/visits.js); this page reads
// the log for the chosen day and month and does the counting in the viewer's
// own time zone (see lib/visits.js for what a "visit" is):
//   • the chosen day — users, visits, pages opened, who they were and what
//     each of them opened (click a person for their timeline)
//   • what was opened that day, page by page
//   • a line chart of the month, day by day, and the month's most active users
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Topbar } from '@/components/Topbar';
import { HeroBanner } from '@/components/HeroStat';
import { visitsGet } from '@/lib/api';
import { routes } from '@/routes';
import { summarize, monthSeries, niceMax, startOfDay, startOfMonth, addDays, addMonths } from '@/lib/visits';
import { fmtNumber } from '@/lib/format';
import { cn } from '@/lib/cn';
import {
  Activity, ArrowLeft, Users, MousePointerClick, FileText, Clock, ChevronDown, ChevronLeft, ChevronRight,
  TrendingUp, TrendingDown, AlertTriangle, RefreshCw, Eye,
} from 'lucide-react';

// ── Formatting ───────────────────────────────────────────────────────────────
const PAGE_LABEL = Object.fromEntries(routes.map((r) => [r.path, r.label]));
const pageName = (p) => PAGE_LABEL[p] || p;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s) => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
const fmtTime = (t) => (t ? new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '—');
const fmtDay = (d) => d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
const fmtMonth = (d) => d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
const hourLabel = (h) => (h == null ? '—' : `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`);
const initialsOf = (s) => String(s || '').split(/[\s@._,-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
const plural = (n, word) => `${fmtNumber(n)} ${word}${n === 1 ? '' : 's'}`;

function Delta({ now, before }) {
  const a = Number(now) || 0, b = Number(before) || 0;
  if (a === b) return <span className="text-[11px] font-semibold text-muted-fg">same as the day before</span>;
  const up = a > b; const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-[11px] font-bold', up ? 'text-emerald-700 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300')}>
      <Icon size={12} /> {up ? '+' : '−'}{fmtNumber(Math.abs(a - b))} vs the day before
    </span>
  );
}

function ErrorNote({ error, onRetry }) {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-700 dark:text-amber-300">
      <AlertTriangle size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="font-semibold">Couldn't load the visit log.</div>
        <div className="mt-0.5 break-words text-xs">{error?.message || 'Unknown error'}</div>
      </div>
      {onRetry && <button type="button" onClick={onRetry} className="shrink-0 rounded-lg border border-amber-500/40 px-2.5 py-1 text-xs font-semibold hover:bg-amber-500/10">Try again</button>}
    </div>
  );
}

// ── Month line chart (one line, one axis; hover a day for its numbers) ───────
const METRICS = { users: 'Users', visits: 'Visits', pages: 'Pages opened' };
function TrendChart({ series, metric, selectedDay, onPickDay }) {
  const [hover, setHover] = useState(null);
  const W = 760, H = 230, L = 34, R = 12, T = 14, B = 26;
  const n = series.length;
  const vals = series.map((s) => s[metric]);
  const top = niceMax(Math.max(0, ...vals.filter((v) => v != null)));
  const x = (i) => L + (n <= 1 ? 0 : (i * (W - L - R)) / (n - 1));
  const y = (v) => T + (1 - v / top) * (H - T - B);
  const pts = series.map((s, i) => (s[metric] == null ? null : { i, x: x(i), y: y(s[metric]), v: s[metric], date: s.date })).filter(Boolean);
  const line = pts.map((p, k) => `${k ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const area = pts.length > 1 ? `${line} L${pts[pts.length - 1].x.toFixed(1)},${y(0)} L${pts[0].x.toFixed(1)},${y(0)} Z` : '';
  const selKey = selectedDay ? startOfDay(selectedDay).getTime() : null;
  const h = hover != null ? pts.find((p) => p.i === hover) : null;
  const band = n > 1 ? (W - L - R) / (n - 1) : W - L - R;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full select-none" role="img" aria-label={`${METRICS[metric]} per day`}
      onMouseLeave={() => setHover(null)}>
      <defs>
        <linearGradient id="uv-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#0ea5e9" stopOpacity="0" />
        </linearGradient>
      </defs>
      {/* grid + y axis */}
      {[0, 1, 2, 3, 4].map((k) => {
        const v = (top / 4) * k;
        return (
          <g key={k}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="stroke-border" strokeWidth="1" strokeDasharray={k ? '3 4' : undefined} />
            <text x={L - 6} y={y(v) + 3} textAnchor="end" className="fill-muted-fg" fontSize="10">{fmtNumber(v)}</text>
          </g>
        );
      })}
      {/* x axis: every 5th day plus the first and last */}
      {series.map((s, i) => ((i === 0 || i === n - 1 || ((i + 1) % 5 === 0 && n - 1 - i >= 2)) ? (
        <text key={i} x={x(i)} y={H - 8} textAnchor="middle" className="fill-muted-fg" fontSize="10">{s.date.getDate()}</text>
      ) : null))}
      {area && <path d={area} fill="url(#uv-area)" />}
      {pts.length > 1 && <path d={line} fill="none" stroke="#0ea5e9" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
      {pts.map((p) => {
        const sel = selKey === startOfDay(p.date).getTime();
        return <circle key={p.i} cx={p.x} cy={p.y} r={sel || hover === p.i ? 5 : 3} fill="#0ea5e9" className="stroke-card" strokeWidth="2" />;
      })}
      {/* hover / click targets, one band per day */}
      {pts.map((p) => (
        <rect key={p.i} x={p.x - band / 2} y={T} width={band} height={H - T - B} fill="transparent" className="cursor-pointer"
          onMouseEnter={() => setHover(p.i)} onClick={() => onPickDay?.(p.date)}>
          <title>{`${p.date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}: ${fmtNumber(p.v)} ${METRICS[metric].toLowerCase()}`}</title>
        </rect>
      ))}
      {h && (() => {
        const label = `${h.date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} · ${fmtNumber(h.v)} ${METRICS[metric].toLowerCase()}`;
        const w = label.length * 6.1 + 16;
        const bx = Math.min(W - R - w, Math.max(L, h.x - w / 2));
        const by = h.y - 34 < T ? h.y + 12 : h.y - 34;
        return (
          <g pointerEvents="none">
            <line x1={h.x} x2={h.x} y1={T} y2={H - B} stroke="#0ea5e9" strokeOpacity="0.35" strokeWidth="1" />
            <rect x={bx} y={by} width={w} height={22} rx="6" className="fill-fg" opacity="0.92" />
            <text x={bx + w / 2} y={by + 15} textAnchor="middle" className="fill-bg" fontSize="11" fontWeight="600">{label}</text>
          </g>
        );
      })()}
    </svg>
  );
}

// ── One user's row for the chosen day (opens into their timeline) ────────────
const USER_GRID = 'md:grid-cols-[minmax(0,1.5fr)_64px_72px_128px_minmax(0,1.7fr)_16px]';
function UserRow({ u, info, open, onToggle }) {
  const name = info?.name || u.email.split('@')[0];
  return (
    <div>
      <button type="button" onClick={onToggle} aria-expanded={open}
        className={cn('grid w-full grid-cols-1 gap-x-3 gap-y-1 px-4 py-2.5 text-left transition hover:bg-muted/50 md:items-center', USER_GRID)}>
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-sky-500 to-cyan-500 text-[11px] font-extrabold text-white shadow-sm">{initialsOf(name)}</span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-bold">{name}</span>
            <span className="block truncate text-[11px] text-muted-fg">{u.email}{info?.role ? ` · ${info.role}` : ''}</span>
          </span>
        </span>
        <span className="text-[13px] font-extrabold tabular-nums md:text-right">{fmtNumber(u.visits)}</span>
        <span className="text-[13px] font-extrabold tabular-nums md:text-right">{fmtNumber(u.pages)}</span>
        <span className="text-[12px] tabular-nums text-fg/85">{fmtTime(u.first)} – {fmtTime(u.last)}</span>
        <span className="flex min-w-0 flex-wrap gap-1">
          {u.topPages.slice(0, 3).map((p) => (
            <span key={p.path} className="inline-flex max-w-full items-center gap-1 truncate rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold text-fg/80">
              <span className="truncate">{pageName(p.path)}</span>{p.n > 1 && <span className="tabular-nums text-muted-fg">×{p.n}</span>}
            </span>
          ))}
          {u.topPages.length > 3 && <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-semibold text-muted-fg">+{u.topPages.length - 3} more</span>}
        </span>
        <ChevronDown size={15} className={cn('hidden text-muted-fg transition-transform md:block', open && 'rotate-180 text-primary')} />
      </button>
      {open && (
        <div className="border-t border-border/60 bg-muted/30 px-4 py-3 pl-[62px]">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {u.topPages.map((p) => (
              <span key={p.path} className="inline-flex items-center gap-1 rounded-md bg-card px-1.5 py-0.5 text-[11px] font-semibold ring-1 ring-border">
                {pageName(p.path)} <span className="tabular-nums text-muted-fg">×{p.n}</span>
              </span>
            ))}
          </div>
          <ol className="grid gap-x-6 gap-y-0.5 sm:grid-cols-2 xl:grid-cols-3">
            {u.entries.map((v, i) => (
              <li key={`${v.t}-${i}`} className="flex items-baseline gap-2 text-[12px]">
                <span className="w-[68px] shrink-0 tabular-nums text-muted-fg">{fmtTime(v.t)}</span>
                <span className="truncate font-medium">{pageName(v.p)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function UserVisits() {
  const now = useMemo(() => new Date(), []);
  const [day, setDay] = useState(() => startOfDay(now));
  const [month, setMonth] = useState(() => startOfMonth(now));
  const [metric, setMetric] = useState('users');
  const [openUser, setOpenUser] = useState(null);
  const isToday = startOfDay(now).getTime() === day.getTime();

  // The chosen day together with the day before (for the comparison); refreshed
  // every minute while looking at today.
  const dayFrom = addDays(day, -1).getTime(), dayTo = addDays(day, 1).getTime();
  const dayQ = useQuery({
    queryKey: ['visits', dayFrom, dayTo], queryFn: () => visitsGet(dayFrom, dayTo),
    refetchInterval: isToday ? 60_000 : false, staleTime: 30_000,
  });
  const monthFrom = month.getTime(), monthTo = addMonths(month, 1).getTime();
  const monthQ = useQuery({ queryKey: ['visits', monthFrom, monthTo], queryFn: () => visitsGet(monthFrom, monthTo), staleTime: 60_000 });

  const dayEvents = dayQ.data?.events;
  const today = useMemo(() => summarize(dayEvents, day.getTime(), addDays(day, 1).getTime()), [dayEvents, day]);
  const before = useMemo(() => summarize(dayEvents, addDays(day, -1).getTime(), day.getTime()), [dayEvents, day]);
  const monthEvents = monthQ.data?.events;
  const series = useMemo(() => monthSeries(monthEvents, month, now), [monthEvents, month, now]);
  const monthSum = useMemo(() => summarize(monthEvents, monthFrom, monthTo), [monthEvents, monthFrom, monthTo]);
  const userInfo = { ...(monthQ.data?.users || {}), ...(dayQ.data?.users || {}) };
  const since = dayQ.data?.since ?? monthQ.data?.since ?? null;
  const activeDays = series.filter((s) => (s.users || 0) > 0);
  const busiest = activeDays.reduce((b, s) => (!b || s.users > b.users ? s : b), null);
  const maxPageOpens = Math.max(1, ...today.pages.map((p) => p.opens));
  const canNextMonth = addMonths(month, 1).getTime() <= startOfMonth(now).getTime();
  const pickDay = (d) => { const x = startOfDay(d); if (x.getTime() <= startOfDay(now).getTime()) { setDay(x); setOpenUser(null); } };
  const refresh = () => { dayQ.refetch(); monthQ.refetch(); };

  const ctl = 'rounded-lg border border-sky-500/25 bg-white/80 text-xs font-semibold text-fg outline-none transition focus:border-sky-500/60 dark:bg-white/5';
  const chip = (label, value, sub, Icon, tone) => (
    <div className="rounded-xl border border-sky-500/20 bg-white/60 px-3 py-2 dark:bg-white/5">
      <div className="flex items-center gap-1.5 text-[9px] font-bold uppercase tracking-wider text-muted-fg">
        <span className={cn('grid h-4 w-4 place-items-center rounded text-white', tone)}><Icon size={9} strokeWidth={2.5} /></span>
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1.5 truncate text-xl font-extrabold leading-none tabular-nums" title={typeof value === 'string' ? value : undefined}>{dayQ.isLoading ? '…' : value}</div>
      <div className="mt-1 truncate text-[11px] text-muted-fg">{sub}</div>
    </div>
  );
  const th = 'text-[10px] font-bold uppercase tracking-wider text-muted-fg';
  const seg = (on) => cn('rounded-md px-2.5 py-1 text-xs font-semibold whitespace-nowrap transition', on ? 'bg-primary text-primary-fg shadow-sm' : 'text-muted-fg hover:text-fg');

  return (
    <>
      <Topbar title="User Visits" subtitle="Who used CFC Hub, how often, and what they opened"
        actions={(
          <Link to="/admin" className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-fg/80 transition hover:bg-muted hover:text-fg">
            <ArrowLeft size={14} /> User Management
          </Link>
        )} />
      <div className="flex flex-1 flex-col gap-3 bg-bg p-4">
        {/* The chosen day */}
        <HeroBanner icon={Activity} decorIcon={Eye} accent="sky">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-widest text-sky-700 dark:text-sky-300">{isToday ? 'Today · ' : ''}{fmtDay(day)}</div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                <span className="text-4xl font-extrabold leading-none tabular-nums tracking-tight text-sky-700 dark:text-sky-200">{dayQ.isLoading ? '…' : fmtNumber(today.userCount)}</span>
                <span className="text-sm font-semibold text-fg/80">user{today.userCount === 1 ? '' : 's'} visited</span>
                {!dayQ.isLoading && <Delta now={today.userCount} before={before.userCount} />}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => pickDay(addDays(day, -1))} aria-label="Previous day" title="Previous day" className={cn(ctl, 'grid h-8 w-8 place-items-center hover:bg-white')}><ChevronLeft size={14} /></button>
              <input type="date" value={ymd(day)} max={ymd(now)} aria-label="Day"
                onChange={(e) => { const d = parseYmd(e.target.value); if (d) pickDay(d); }} className={cn(ctl, 'px-2 py-1.5')} />
              <button type="button" onClick={() => pickDay(addDays(day, 1))} disabled={isToday} aria-label="Next day" title="Next day" className={cn(ctl, 'grid h-8 w-8 place-items-center hover:bg-white disabled:opacity-40')}><ChevronRight size={14} /></button>
              {!isToday && <button type="button" onClick={() => pickDay(now)} className={cn(ctl, 'px-2.5 py-1.5 hover:bg-white')}>Today</button>}
              <button type="button" onClick={refresh} aria-label="Reload" title="Reload" className={cn(ctl, 'grid h-8 w-8 place-items-center text-sky-600 hover:bg-white dark:text-sky-300')}>
                <RefreshCw size={13} className={cn((dayQ.isFetching || monthQ.isFetching) && 'animate-spin')} />
              </button>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {chip('Visits', fmtNumber(today.visits), 'separate sittings', Users, 'bg-sky-500')}
            {chip('Pages opened', fmtNumber(today.pageOpens), `${fmtNumber(before.pageOpens)} the day before`, MousePointerClick, 'bg-violet-500')}
            {chip('Most opened', today.pages[0] ? pageName(today.pages[0].path) : '—', today.pages[0] ? `${plural(today.pages[0].opens, 'time')} · ${plural(today.pages[0].users, 'user')}` : 'nothing opened', FileText, 'bg-emerald-500')}
            {chip('Busiest hour', hourLabel(today.busiestHour), today.busiestHour != null ? `${plural(today.byHour[today.busiestHour], 'page')} opened` : 'no activity', Clock, 'bg-amber-500')}
            {chip('Last activity', fmtTime(today.last), today.last ? 'most recent page open' : 'no activity', Activity, 'bg-rose-500')}
          </div>
        </HeroBanner>

        {dayQ.error ? <ErrorNote error={dayQ.error} onRetry={() => dayQ.refetch()} /> : (
          <div className="grid gap-3 xl:grid-cols-[minmax(0,5fr)_minmax(0,2fr)]">
            {/* Who visited */}
            <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-sm">
              <div className="flex items-center gap-1.5 border-b border-border px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-muted-fg">
                <Users size={13} /> Who visited
                <span className="rounded-full bg-muted px-1.5 tabular-nums">{today.userCount}</span>
                <span className="ml-auto font-medium normal-case tracking-normal">click a person to see everything they opened</span>
              </div>
              {dayQ.isLoading ? <div className="px-4 py-8 text-center text-sm text-muted-fg">Loading…</div>
                : today.users.length === 0 ? (
                  <div className="px-4 py-10 text-center text-sm text-muted-fg">
                    Nobody used CFC Hub on this day{since && day.getTime() < startOfDay(new Date(since)).getTime() ? ' — visits were not being recorded yet' : ''}.
                  </div>
                ) : (
                  <>
                    <div className={cn('hidden gap-x-3 border-b border-border bg-muted/50 px-4 py-2 md:grid', USER_GRID)}>
                      <span className={th}>User</span>
                      <span className={cn(th, 'text-right')}>Visits</span>
                      <span className={cn(th, 'text-right')}>Pages</span>
                      <span className={th}>First – last seen</span>
                      <span className={th}>What they opened</span>
                      <span />
                    </div>
                    <div className="divide-y divide-border/60">
                      {today.users.map((u) => (
                        <UserRow key={u.email} u={u} info={userInfo[u.email]} open={openUser === u.email} onToggle={() => setOpenUser((cur) => (cur === u.email ? null : u.email))} />
                      ))}
                    </div>
                  </>
                )}
            </div>

            {/* What was opened */}
            <div className="min-w-0 rounded-xl border border-border bg-card shadow-sm">
              <div className="flex items-center gap-1.5 border-b border-border px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-muted-fg">
                <FileText size={13} /> What was opened
                <span className="rounded-full bg-muted px-1.5 tabular-nums">{today.pages.length}</span>
              </div>
              {today.pages.length === 0 ? <div className="px-4 py-10 text-center text-sm text-muted-fg">{dayQ.isLoading ? 'Loading…' : 'No pages opened.'}</div> : (
                <ul className="space-y-2.5 p-4">
                  {today.pages.map((p) => (
                    <li key={p.path} title={`${pageName(p.path)}: opened ${plural(p.opens, 'time')} by ${plural(p.users, 'user')}`}>
                      <div className="flex items-baseline justify-between gap-2 text-[12px]">
                        <span className="truncate font-semibold">{pageName(p.path)}</span>
                        <span className="shrink-0 tabular-nums text-muted-fg"><b className="text-fg">{fmtNumber(p.opens)}</b> · {plural(p.users, 'user')}</span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/[0.07] dark:bg-white/10">
                        <div className="h-full rounded-full bg-sky-500" style={{ width: `${Math.max(3, (p.opens / maxPageOpens) * 100)}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {/* The month */}
        <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted-fg"><TrendingUp size={13} /> {METRICS[metric]} per day</div>
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setMonth((m) => addMonths(m, -1))} aria-label="Previous month" className="grid h-7 w-7 place-items-center rounded-lg border border-border text-fg/70 transition hover:bg-muted"><ChevronLeft size={14} /></button>
              <span className="min-w-[124px] text-center text-sm font-extrabold">{fmtMonth(month)}</span>
              <button type="button" onClick={() => setMonth((m) => addMonths(m, 1))} disabled={!canNextMonth} aria-label="Next month" className="grid h-7 w-7 place-items-center rounded-lg border border-border text-fg/70 transition hover:bg-muted disabled:opacity-40"><ChevronRight size={14} /></button>
            </div>
            <div className="ml-auto inline-flex rounded-lg border border-border bg-muted/40 p-0.5" role="group" aria-label="What to chart">
              {Object.entries(METRICS).map(([k, label]) => (
                <button key={k} type="button" onClick={() => setMetric(k)} aria-pressed={metric === k} className={seg(metric === k)}>{label}</button>
              ))}
            </div>
          </div>
          {monthQ.error ? <div className="mt-3"><ErrorNote error={monthQ.error} onRetry={() => monthQ.refetch()} /></div> : (
            <>
              <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-muted-fg">
                <span><b className="text-fg">{fmtNumber(monthSum.userCount)}</b> different user{monthSum.userCount === 1 ? '' : 's'} this month</span>
                <span><b className="text-fg">{fmtNumber(monthSum.visits)}</b> visits</span>
                <span><b className="text-fg">{fmtNumber(monthSum.pageOpens)}</b> pages opened</span>
                {activeDays.length > 0 && <span><b className="text-fg">{(activeDays.reduce((t, s) => t + s.users, 0) / activeDays.length).toFixed(1)}</b> users on an average active day</span>}
                {busiest && <span>busiest day <b className="text-fg">{busiest.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</b> ({plural(busiest.users, 'user')})</span>}
              </div>
              <div className="mt-2">
                {monthQ.isLoading ? <div className="py-16 text-center text-sm text-muted-fg">Loading…</div>
                  : <TrendChart series={series} metric={metric} selectedDay={day} onPickDay={pickDay} />}
              </div>
              {monthSum.users.length > 0 && (
                <div className="mt-3 border-t border-border pt-3">
                  <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-muted-fg">Most active this month</div>
                  <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                    {monthSum.users.slice(0, 8).map((u) => {
                      const name = userInfo[u.email]?.name || u.email.split('@')[0];
                      return (
                        <div key={u.email} className="flex items-center gap-2.5 rounded-lg border border-border px-2.5 py-2" title={u.email}>
                          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-sky-500 to-cyan-500 text-[11px] font-extrabold text-white">{initialsOf(name)}</span>
                          <span className="min-w-0">
                            <span className="block truncate text-[12px] font-bold">{name}</span>
                            <span className="block truncate text-[11px] text-muted-fg">{plural(u.days, 'day')} · {plural(u.visits, 'visit')} · {plural(u.pages, 'page')}</span>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-1 text-[11px] text-muted-fg">
          A visit is one sitting: page opens by the same person with no gap longer than 30 minutes. Times are in your own time zone.
          {since && <> Visits have been recorded since {new Date(since).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.</>}
        </div>
      </div>
    </>
  );
}
