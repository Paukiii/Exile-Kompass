// Preisverlauf aus der offiziellen Currency Exchange von GGG (pathofexile.com).
// Quelle: https://www.pathofexile.com/developer/docs/reference  (öffentlich, ohne Anmeldung)
//   GET https://web.poecdn.com/api/currency-exchange/poe2/<stunde>
//   Antwort: { next_change_id, markets:[{ league, market_id, market_pair:[a,b],
//              volume_traded:{a,b}, lowest_ratio:{a,b}, highest_ratio:{a,b}, lowest_stock, highest_stock }] }
//   Jede Antwort ist die Zusammenfassung EINER vergangenen Stunde (die laufende Stunde gibt es nie).
//
// Schreibt data/history.json (v2):
//   h: die letzten 72 Stunden, d: die letzten 90 Tage (jeder Tag = alle seine Stunden zusammengerechnet)
//   p[name][i] = [Ø-Preis, Tief, Hoch, Umsatz in Divine, Menge]  – Preise in Divine
//   r[i]       = [Ø, Tief, Hoch] Exalted pro Divine, plus Chaos pro Divine
// Jeder Lauf holt alle neuen Stunden und füllt danach ein Stück Vergangenheit auf, bis 90 Tage voll sind.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const REPO = process.env.GITHUB_REPOSITORY || 'local/poe2-helfer';
const UA = `poe2-helfer/1.0 (+https://github.com/${REPO})`;
const [owner, repo] = REPO.split('/');
const PAGES = process.env.PAGES_URL || `https://${owner.toLowerCase()}.github.io/${repo}/`;
const CX = process.env.CX_BASE || 'https://web.poecdn.com/api/currency-exchange/poe2/';
const NAMES_URLS = (process.env.NAMES_URLS || 'https://repoe-fork.github.io/poe2/base_items.min.json https://repoe-fork.github.io/poe2/base_items.json').split(' ');
const OUT = process.env.OUT_HIST || 'data/history.json';
const PRICES = process.env.PRICES || 'data/prices.json';
const HOURS = 72, DAYS = 90;
const BUDGET = +(process.env.CX_BUDGET || 30);     // höchstens so viele Stunden-Abrufe pro Lauf
const PAUSE = +(process.env.CX_PAUSE ?? 1500);     // Pause zwischen Abrufen (ms) – schont GGG
const NOW = process.env.NOW ? +process.env.NOW : Date.now();
const DIV = 'Metadata/Items/Currency/CurrencyModValues';       // Divine Orb
const EX = 'Metadata/Items/Currency/CurrencyAddModToRare';     // Exalted Orb
const CH = 'Metadata/Items/Currency/CurrencyRerollRare';       // Chaos Orb

const sleep = ms => new Promise(r => setTimeout(r, ms));
const r4 = x => x == null || !isFinite(x) ? null : +x.toPrecision(4);
const hourOf = ms => Math.floor(ms / 3600000) * 3600;
const dayOf = ts => new Date(ts * 1000).toISOString().slice(0, 10);
let stop = false;

async function getJSON(url, file) {
  if (file) return JSON.parse(await readFile(file, 'utf8'));
  const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  if (r.status === 429) { stop = true; throw new Error('429 – zu viele Anfragen, mache beim nächsten Lauf weiter'); }
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

// ---------- vorhandenen Verlauf + Namen laden ----------
let hist = null;
try { hist = process.env.HIST_SRC ? JSON.parse(await readFile(process.env.HIST_SRC, 'utf8')) : await getJSON(PAGES + 'data/history.json'); } catch { hist = null; }
let league = null;
try { league = JSON.parse(await readFile(PRICES, 'utf8')).league || null; } catch {}
if (!hist || hist.v !== 2 || (league && hist.ninjaLeague && hist.ninjaLeague !== league)) {
  hist = { v: 2, src: 'ggg', league: null, ninjaLeague: league, names: {}, cx: { newest: null, oldest: null },
    h: { t: [], r: [], c: [], p: {} }, d: { t: [], r: [], c: [], n: [], p: {} } };
}
hist.ninjaLeague = league || hist.ninjaLeague;

const names = hist.names || {};
async function loadNames() {
  for (const u of NAMES_URLS) {
    try {
      const b = process.env.NAMES_FILE ? JSON.parse(await readFile(process.env.NAMES_FILE, 'utf8')) : await getJSON(u);
      const entries = Array.isArray(b) ? b.map(x => [x.id || x.metadata_id, x]) : Object.entries(b);
      const m = {};
      for (const [id, x] of entries) if (id && x && x.name) m[id] = x.name;
      if (Object.keys(m).length > 100) return m;
    } catch (e) { console.warn('Namen nicht geladen:', u, e.message); }
  }
  return null;
}
const allNames = await loadNames();
const nameOf = id => names[id] || (allNames && allNames[id]) || null;

// ---------- eine Stunde auswerten ----------
// Preis von A in B: volume_traded[B] / volume_traded[A] (= tatsächlich bezahlt / bekommen)
// Tief/Hoch aus lowest_ratio / highest_ratio (beide Richtungen, wir nehmen Min/Max).
function pairStats(m, a, b) {
  const va = m.volume_traded?.[a], vb = m.volume_traded?.[b];
  const lr = m.lowest_ratio || {}, hr = m.highest_ratio || {};
  const cands = [lr[a] && lr[b] ? lr[b] / lr[a] : null, hr[a] && hr[b] ? hr[b] / hr[a] : null].filter(x => x > 0 && isFinite(x));
  let avg = va > 0 && vb > 0 ? vb / va : (cands.length ? cands.reduce((s, x) => s + x, 0) / cands.length : null);
  if (!(avg > 0)) return null;
  // Ausreißer verwerfen: GGGs lowest/highest_ratio passen nicht immer paarweise zusammen
  // (echte Daten zeigten z. B. 1 Exalted pro Divine als „Tief“). Nur Werte bis Faktor 2 vom Ø zählen.
  const okc = cands.filter(x => x >= avg / 2 && x <= avg * 2);
  let lo = okc.length ? Math.min(...okc) : avg, hi = okc.length ? Math.max(...okc) : avg;
  lo = Math.min(lo, avg); hi = Math.max(hi, avg);
  return { avg, lo, hi, qty: va > 0 ? va : 0 };
}
function chooseLeague(markets, strict) {
  const vol = {};
  for (const m of markets) vol[m.league] = (vol[m.league] || 0) + 1;
  if (strict) return hist.league && vol[hist.league] ? hist.league : null;   // Vergangenheit: nur die bekannte Liga
  if (league && vol[league]) return league;
  if (hist.league && vol[hist.league]) return hist.league;
  const bad = l => /standard|hardcore|solo self-found|ssf/i.test(l) ? 2 : /early access/i.test(l) ? 1 : 0;
  const cand = Object.entries(vol).sort((a, b) => bad(a[0]) - bad(b[0]) || b[1] - a[1]);
  return cand[0]?.[0] || null;
}
function digest(data, strict) {
  const ms = data.markets || [];
  if (!ms.length) return null;
  const lg = chooseLeague(ms, strict); if (!lg) return null;
  hist.league = lg;
  const mk = ms.filter(m => m.league === lg && Array.isArray(m.market_pair) && m.market_pair.length === 2);
  const find = (a, b) => mk.find(m => m.market_pair.includes(a) && m.market_pair.includes(b));
  const dx = find(DIV, EX), dc = find(DIV, CH);
  const exR = dx && pairStats(dx, DIV, EX);          // Exalted pro Divine
  if (!exR) return null;                             // ohne Divine↔Exalted kein Umrechnen möglich
  const chR = dc && pairStats(dc, DIV, CH);
  const anchor = { [DIV]: 1, [EX]: 1 / exR.avg };
  if (chR) anchor[CH] = 1 / chR.avg;
  const acc = {};                                    // id -> {qty, paid, lo, hi}
  for (const m of mk) {
    const [a, b] = m.market_pair;
    for (const [it, an] of [[a, b], [b, a]]) {
      if (!(an in anchor) || it === DIV) continue;
      if (it in anchor && an !== DIV) continue;      // Ex/Chaos nur gegen Divine bewerten
      const s = pairStats(m, it, an); if (!s) continue;
      const f = anchor[an], A = acc[it] ||= { qty: 0, paid: 0, lo: Infinity, hi: 0, n: 0 };
      A.lo = Math.min(A.lo, s.lo * f); A.hi = Math.max(A.hi, s.hi * f);
      if (s.qty > 0) { A.qty += s.qty; A.paid += s.qty * s.avg * f } else { A.n++; A.paid += s.avg * f }
    }
  }
  const items = {};
  for (const [id, A] of Object.entries(acc)) {
    const nm = nameOf(id); if (!nm || !/^[^"<>\r\n\t\u0000-\u001f]{1,100}$/.test(nm)) continue;   // nur unbedenkliche Namen
    names[id] = nm;
    const avg = A.qty > 0 ? A.paid / A.qty : A.paid / Math.max(1, A.n);
    if (!(avg > 0)) continue;
    items[nm] = [avg, Math.min(A.lo, avg), Math.max(A.hi, avg), A.qty > 0 ? A.paid : 0, A.qty];
  }
  return { rate: [exR.avg, exR.lo, exR.hi, exR.qty], ch: chR ? chR.avg : null, items };
}

// ---------- in Stunden- und Tagesliste einsortieren ----------
function slot(S, key, sorted) {
  let i = S.t.indexOf(key);
  if (i >= 0) return i;
  i = S.t.findIndex(k => k > key); if (i < 0) i = S.t.length;
  S.t.splice(i, 0, key); S.r.splice(i, 0, null); S.c.splice(i, 0, null); if (S.n) S.n.splice(i, 0, 0);
  for (const n in S.p) S.p[n].splice(i, 0, null);
  return i;
}
function putHour(ts, g) {
  if (ts < hourOf(NOW) - HOURS * 3600) return;     // zu alt für die Stundenliste
  const S = hist.h, i = slot(S, ts);
  S.r[i] = [r4(g.rate[0]), r4(g.rate[1]), r4(g.rate[2]), r4(g.rate[3])];   // + gehandelte Divines S.c[i] = r4(g.ch);
  for (const [n, v] of Object.entries(g.items)) { (S.p[n] ||= new Array(S.t.length).fill(null))[i] = v.map(r4); }
}
// Tageskerze: [Ø, Tief, Hoch, Umsatz, Menge, Eröffnung, Schluss, Stunde der Eröffnung, Stunde des Schlusses]
// Eröffnung = Ø der frühesten Stunde des Tages, Schluss = Ø der spätesten (Stunden kommen in beliebiger Reihenfolge).
function oc(o, avg, hr, b = 5) {   // b = Position der Eröffnung (Items 5, Kurs 4)
  if (o.length < b + 4 || o[b + 2] == null) { o[b] = avg; o[b + 1] = avg; o[b + 2] = hr; o[b + 3] = hr; return o; }
  if (hr < o[b + 2]) { o[b] = avg; o[b + 2] = hr; }
  if (hr > o[b + 3]) { o[b + 1] = avg; o[b + 3] = hr; }
  return o;
}
function mergeDay(ts, g) {
  const day = dayOf(ts), hr = new Date(ts * 1000).getUTCHours();
  if (day < dayOf(hourOf(NOW) - DAYS * 86400)) return;
  const S = hist.d, i = slot(S, day);
  S.n[i] = (S.n[i] || 0) + 1;
  // Kurs: Durchschnitt über die Stunden (gewichtet mit gehandelten Divines), Tief/Hoch über den Tag
  const prev = S.r[i], q = g.rate[3] || 1;
  S.r[i] = oc(prev ? [(prev[0] * prev[3] + g.rate[0] * q) / (prev[3] + q), Math.min(prev[1], g.rate[1]), Math.max(prev[2], g.rate[2]), prev[3] + q, ...prev.slice(4)] : [g.rate[0], g.rate[1], g.rate[2], q], g.rate[0], hr, 4);
  if (g.ch) S.c[i] = S.c[i] ? (S.c[i] * (S.n[i] - 1) + g.ch) / S.n[i] : g.ch;
  for (const [n, v] of Object.entries(g.items)) {
    const arr = (S.p[n] ||= new Array(S.t.length).fill(null)), o = arr[i];
    if (!o) { arr[i] = oc(v.slice(0, 5), v[0], hr); continue; }
    const qty = o[4] + v[4], paid = o[3] + v[3];
    arr[i] = oc([qty > 0 ? paid / qty : (o[0] + v[0]) / 2, Math.min(o[1], v[1]), Math.max(o[2], v[2]), paid, qty, ...o.slice(5)], v[0], hr);
  }
}
function trim() {
  const H = hist.h, minH = hourOf(NOW) - HOURS * 3600;
  let cut = H.t.findIndex(t => t >= minH); if (cut < 0) cut = H.t.length;
  if (cut) { H.t.splice(0, cut); H.r.splice(0, cut); H.c.splice(0, cut); for (const n in H.p) H.p[n].splice(0, cut); }
  const D = hist.d; const over = Math.max(0, D.t.length - DAYS);
  if (over) { D.t.splice(0, over); D.r.splice(0, over); D.c.splice(0, over); D.n.splice(0, over); for (const n in D.p) D.p[n].splice(0, over); }
  for (const S of [H, D]) for (const n in S.p) if (S.p[n].every(x => x === null)) delete S.p[n];
  // Tageswerte runden (Menge/Umsatz bleiben für spätere Stunden genau genug)
  for (const n in D.p) D.p[n] = D.p[n].map(v => v && v.map(r4));
  D.r = D.r.map(v => v && v.map(r4)); D.c = D.c.map(r4);
}

// ---------- abholen ----------
let used = 0, added = 0;
let miss = 0;
async function take(ts, strict) {
  if (used >= BUDGET || stop) return 'budget';
  used++;
  const data = await getJSON(CX + ts, process.env.CX_DIR ? `${process.env.CX_DIR}/${ts}.json` : null);
  if (PAUSE) await sleep(PAUSE);
  const done = +data.next_change_id > ts;          // Stunde bei GGG abgeschlossen?
  const g = done ? digest(data, strict) : null;
  if (g) { putHour(ts, g); mergeDay(ts, g); added++; miss = 0 } else if (done) miss++;
  return done ? +data.next_change_id : 'open';
}
const last = hourOf(NOW) - 3600;                    // letzte abgeschlossene Stunde
try {
  // 1) vorwärts: alle neuen Stunden
  let ts = hist.cx.newest ? hist.cx.newest + 3600 : last;
  if (!hist.cx.newest) { hist.cx.newest = last - 3600; hist.cx.oldest = last; }
  while (ts <= last) {
    const nx = await take(ts, false);
    if (nx === 'budget' || nx === 'open') break;     // Budget weg / Stunde noch nicht fertig → nächster Lauf
    hist.cx.newest = ts;
    ts = Math.max(ts + 3600, nx);
  }
  // 2) rückwärts: Vergangenheit auffüllen, bis 90 Tage abgedeckt sind
  const goal = hourOf(NOW) - DAYS * 86400;
  miss = 0;
  while (hist.cx.oldest > goal) {
    const t = hist.cx.oldest - 3600;
    const nx = await take(t, !!hist.league);         // sobald die Liga feststeht: nur noch diese Liga
    if (nx === 'budget' || nx === 'open') break;
    hist.cx.oldest = t;
    if (miss >= 24) { hist.cx.oldest = goal; console.log('Ligastart erreicht – weiter zurück gibt es keine Daten.'); break; }
  }
} catch (e) { console.warn('Abbruch:', e.message); }

trim();
hist.names = names; hist.updated = new Date(NOW).toISOString();
hist.cover = { hours: hist.h.t.length, days: hist.d.t.length, from: hist.cx.oldest ? new Date(hist.cx.oldest * 1000).toISOString() : null };
await mkdir(OUT.split('/').slice(0, -1).join('/') || '.', { recursive: true });
await writeFile(OUT, JSON.stringify(hist));
console.log(`GGG-Verlauf: ${added} Stunden neu (${used} Abrufe) · Liga ${hist.league} · ${hist.h.t.length} Std. / ${hist.d.t.length} Tage · ${Object.keys(hist.h.p).length} Items`);
