// Turning the raw visit log (one entry per page open: { t, e, p }) into the
// numbers the User Visits page shows. Pure functions — all dates are worked out
// in the viewer's own time zone, so "today" matches the clock on their screen.
//
// Two counts appear throughout:
//   pages  = page opens (every entry in the log)
//   visits = sittings — a run of page opens by one user with no gap longer than
//            VISIT_GAP_MS. Someone who uses the hub in the morning and again
//            after lunch made 2 visits, however many pages they opened.

export const VISIT_GAP_MS = 30 * 60 * 1000;
export const DAY_MS = 86_400_000;

export const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
export const startOfMonth = (d) => new Date(d.getFullYear(), d.getMonth(), 1);
export const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);

// Number of visits in one user's entries (must be sorted oldest → newest).
function countVisits(times) {
  let n = 0, last = -Infinity;
  for (const t of times) { if (t - last > VISIT_GAP_MS) n += 1; last = t; }
  return n;
}

// Everything about one stretch of time (a day, a month…): per-user and per-page.
export function summarize(events, from, to) {
  const list = (Array.isArray(events) ? events : []).filter((v) => v && v.t >= from && v.t < to).sort((a, b) => a.t - b.t);
  const byUser = new Map();
  const byPage = new Map();
  const byHour = new Array(24).fill(0);
  for (const v of list) {
    let u = byUser.get(v.e);
    if (!u) { u = { email: v.e, times: [], pages: new Map(), entries: [] }; byUser.set(v.e, u); }
    u.times.push(v.t); u.entries.push(v);
    u.pages.set(v.p, (u.pages.get(v.p) || 0) + 1);
    let p = byPage.get(v.p);
    if (!p) { p = { path: v.p, opens: 0, users: new Set() }; byPage.set(v.p, p); }
    p.opens += 1; p.users.add(v.e);
    byHour[new Date(v.t).getHours()] += 1;
  }
  const users = [...byUser.values()].map((u) => ({
    email: u.email,
    visits: countVisits(u.times),
    pages: u.times.length,
    first: u.times[0],
    last: u.times[u.times.length - 1],
    days: new Set(u.times.map((t) => startOfDay(new Date(t)).getTime())).size,
    topPages: [...u.pages.entries()].map(([path, n]) => ({ path, n })).sort((a, b) => b.n - a.n),
    entries: u.entries,
  })).sort((a, b) => b.pages - a.pages || b.last - a.last);
  const pages = [...byPage.values()].map((p) => ({ path: p.path, opens: p.opens, users: p.users.size })).sort((a, b) => b.opens - a.opens);
  let busiestHour = null;
  byHour.forEach((n, h) => { if (n > 0 && (busiestHour == null || n > byHour[busiestHour])) busiestHour = h; });
  return {
    users, pages, byHour, busiestHour,
    userCount: users.length,
    visits: users.reduce((t, u) => t + u.visits, 0),
    pageOpens: list.length,
    last: list.length ? list[list.length - 1].t : null,
  };
}

// One point per day of the month: users, visits and page opens that day.
// Days that haven't happened yet are null so the line stops at today.
export function monthSeries(events, monthStart, now = new Date()) {
  const first = startOfMonth(monthStart);
  const next = addMonths(first, 1);
  const days = Math.round((next - first) / DAY_MS);
  const today = startOfDay(now).getTime();
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const d = addDays(first, i);
    const from = d.getTime(), to = addDays(d, 1).getTime();
    if (from > today) { out.push({ date: d, users: null, visits: null, pages: null }); continue; }
    const s = summarize(events, from, to);
    out.push({ date: d, users: s.userCount, visits: s.visits, pages: s.pageOpens });
  }
  return out;
}

// A tidy axis top for a chart with 4 equal steps: 7 → 8, 23 → 24, 140 → 160.
export function niceMax(v) {
  const need = Math.max(1, Number(v) || 0) / 4;
  if (need <= 10) return Math.max(1, Math.ceil(need)) * 4;
  const pow = 10 ** Math.floor(Math.log10(need));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((x) => x >= need) || 10 * pow;
  return step * 4;
}
