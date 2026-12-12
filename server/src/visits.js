// User visits — a simple log of which signed-in user opened which page, when.
//
// The web app reports each page it opens (POST /api/visits/track); the admin
// "User Visits" page reads the log back for a date range (GET /api/visits).
//
// Stored as one JSON line per page open in server/data/visits.jsonl (runtime
// data, not tracked by git — like users.json / roles.json). The whole log is
// also held in memory so reads never touch the disk. Entries older than
// KEEP_DAYS are dropped when the server starts. Nothing here ever throws into a
// request: tracking must never break the app.

import { appendFile, readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { requireRouteAccess } from './auth.js';
import { readUsers } from './users.js';
import { readRoles } from './roles.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const FILE = process.env.VISITS_FILE || join(__dirname, '..', 'data', 'visits.jsonl');
const KEEP_DAYS = 400;
const DAY = 86_400_000;
const REPEAT_MS = 3000;            // the same user + page again within this = one open (double fire / fast reload)
const MAX_RANGE_MS = 400 * DAY;
const PATH_RE = /^\/[A-Za-z0-9/_-]{0,119}$/;

let events = null;                  // [{ t, e, n, p }] oldest → newest
const lastSeen = new Map();         // email → { p, t } for the repeat check

function load() {
  if (events) return events;
  events = [];
  try {
    if (existsSync(FILE)) {
      const cutoff = Date.now() - KEEP_DAYS * DAY;
      let dropped = 0;
      for (const line of readFileSync(FILE, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const v = JSON.parse(line);
          if (!v || typeof v.t !== 'number' || !v.e || !v.p) continue;
          if (v.t < cutoff) { dropped += 1; continue; }
          events.push({ t: v.t, e: String(v.e), n: String(v.n || ''), p: String(v.p) });
        } catch { /* skip a damaged line */ }
      }
      events.sort((a, b) => a.t - b.t);
      // Rewrite the file without the expired lines so it doesn't grow forever.
      if (dropped > 0) writeFileSync(FILE, events.map((v) => JSON.stringify(v)).join('\n') + (events.length ? '\n' : ''));
    }
  } catch (err) {
    console.error('[visits] could not read the visit log:', err.message);
  }
  return events;
}

export function recordVisit(user, rawPath) {
  const email = String(user?.email || '').trim().toLowerCase();
  const path = String(rawPath || '').split(/[?#]/)[0];
  if (!email || !PATH_RE.test(path)) return false;
  const now = Date.now();
  const prev = lastSeen.get(email);
  if (prev && prev.p === path && now - prev.t < REPEAT_MS) return false;
  lastSeen.set(email, { p: path, t: now });
  const entry = { t: now, e: email, n: String(user?.name || '').slice(0, 80), p: path };
  load().push(entry);
  try {
    if (!existsSync(dirname(FILE))) mkdirSync(dirname(FILE), { recursive: true });
    appendFile(FILE, JSON.stringify(entry) + '\n', (err) => { if (err) console.error('[visits] could not save a visit:', err.message); });
  } catch (err) {
    console.error('[visits] could not save a visit:', err.message);
  }
  return true;
}

export function readVisits(from, to) {
  const all = load();
  const list = all.filter((v) => v.t >= from && v.t < to);
  // Who each e-mail is: the access list first, then the name seen at sign-in.
  const roleLabel = new Map();
  try { for (const r of readRoles()) roleLabel.set(r.id, r.label); } catch { /* labels are optional */ }
  const known = new Map();
  try { for (const u of readUsers()) known.set(u.email, { name: u.name || '', role: roleLabel.get(u.role) || u.role || '' }); } catch { /* optional */ }
  const users = {};
  for (const v of list) {
    if (users[v.e]) { if (!users[v.e].name && v.n) users[v.e].name = v.n; continue; }
    const k = known.get(v.e);
    users[v.e] = { name: k?.name || v.n || '', role: k?.role || '' };
  }
  return {
    since: all.length ? all[0].t : null,          // when tracking began (oldest entry on file)
    events: list.map((v) => ({ t: v.t, e: v.e, p: v.p })),
    users,
  };
}

export function registerVisits(app) {
  // Any signed-in user reports their own page opens (the /api guard has set req.user).
  app.post('/api/visits/track', (req, res) => {
    try { recordVisit(req.user, req.body?.path); } catch (err) { console.error('[visits] track failed:', err.message); }
    res.json({ ok: true });
  });

  // The log is for whoever may open User Management.
  app.get('/api/visits', requireRouteAccess('/admin'), (req, res) => {
    try {
      const now = Date.now();
      let from = Number(req.query?.from), to = Number(req.query?.to);
      if (!Number.isFinite(to) || to <= 0) to = now + DAY;
      if (!Number.isFinite(from) || from <= 0) from = to - 31 * DAY;
      if (from >= to) return res.status(400).json({ error: 'from must be before to' });
      if (to - from > MAX_RANGE_MS) from = to - MAX_RANGE_MS;
      res.json({ ok: true, from, to, ...readVisits(from, to) });
    } catch (err) {
      res.status(500).json({ error: 'visit log unavailable', message: err.message });
    }
  });
}
