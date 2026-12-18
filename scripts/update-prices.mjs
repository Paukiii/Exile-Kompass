// Holt die aktuellen PoE2-Börsenpreise von poe.ninja und schreibt data/prices.json.
// Läuft stündlich in GitHub Actions (siehe .github/workflows/deploy.yml).
// poe.ninja bittet darum, Anfragen über einen eigenen Server zu leiten und einen
// aussagekräftigen User-Agent zu senden – genau das passiert hier.
import { writeFile, mkdir, readFile } from 'node:fs/promises';

const BASE = process.env.NINJA_BASE || 'https://poe.ninja';
const REPO = process.env.GITHUB_REPOSITORY || 'local/poe2-helfer';
const UA = `poe2-helfer/1.0 (+https://github.com/${REPO})`;
const OUT = process.env.OUT || 'data/prices.json';
// Fallback: die zuletzt veröffentlichte Datei, falls poe.ninja gerade nicht antwortet
const [owner, repo] = REPO.split('/');
const PAGES = process.env.PAGES_URL || `https://${owner.toLowerCase()}.github.io/${repo}/`;

// Kategorien laut poe.ninja-Doku (Ritual = Omen, Breach = Katalysatoren, Delirium = Emotionen)
const TYPES = ['Currency', 'Fragments', 'Abyss', 'UncutGems', 'LineageSupportGems', 'Essences', 'SoulCores',
  'Idols', 'Runes', 'Ritual', 'Expedition', 'Delirium', 'Breach', 'Verisium', 'Forgemarks'];

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(path) {
  const r = await fetch(BASE + path, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } });
  if (!r.ok) throw new Error(`${r.status} ${path}`);
  return r.json();
}

async function main() {
  const leagues = await get('/poe2/api/economy/leagues');
  if (!Array.isArray(leagues) || !leagues.length) throw new Error('keine Ligen');
  const league = leagues[0];                       // erste = aktuelle Challenge-Liga
  const q = t => `/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(league.id)}&type=${t}`;

  // 1) Währung: Basis für alles (Preise in Divine umrechnen)
  const cur = await get(q('Currency'));
  const pv = Object.fromEntries((cur.lines || []).map(l => [l.id, l.primaryValue]));
  const inDiv = (value, primary) => {             // Wert in "primary" -> Wert in Divine
    if (primary === 'divine') return value;
    const p = pv[primary], d = pv['divine'];
    return p && d ? value * p / d : null;
  };
  const exD = inDiv(pv['exalted'], cur.core?.primary), chD = inDiv(pv['chaos'], cur.core?.primary);
  if (!(exD > 0 && chD > 0)) throw new Error('Exalted/Chaos-Kurs fehlt');

  const items = {};
  const take = (data, type) => {
    const names = Object.fromEntries([...(data.items || []), ...(data.core?.items || [])].map(i => [i.id, i.name]));
    for (const l of data.lines || []) {
      const name = names[l.id]; const d = inDiv(l.primaryValue, data.core?.primary);
      if (!name || !(d > 0)) continue;
      items[name] = { d: +d.toPrecision(5), v: l.volumePrimaryValue ? Math.round(inDiv(l.volumePrimaryValue, data.core?.primary) * 10) / 10 : 0, c: type };
    }
  };
  take(cur, 'Currency');
  for (const t of TYPES.slice(1)) {                // nacheinander und mit Pause – schont poe.ninja
    await sleep(1500);
    try { take(await get(q(t)), t); } catch (e) { console.warn('übersprungen:', t, e.message); }
  }
  return {
    updated: new Date().toISOString(), league: league.name || league.id, source: 'poe.ninja',
    rates: { ex: +(1 / exD).toFixed(2), ch: +(1 / chD).toFixed(3) }, items
  };
}

let out;
try {
  out = await main();
  console.log(`OK: ${Object.keys(out.items).length} Preise, 1 Div = ${out.rates.ex} Ex / ${out.rates.ch} Chaos (${out.league})`);
} catch (e) {
  console.warn('poe.ninja nicht erreichbar:', e.message, '→ nehme die zuletzt veröffentlichten Preise');
  try { const r = await fetch(PAGES + 'data/prices.json', { headers: { 'User-Agent': UA } }); if (r.ok) out = await r.json(); } catch {}
  if (!out) out = { updated: null, error: 'keine Daten', items: {} };
}
const DIR = OUT.split('/').slice(0, -1).join('/') || '.';
await mkdir(DIR, { recursive: true });
await writeFile(OUT, JSON.stringify(out));

// ---------- Preisverlauf: 3 Tage stündlich + 90 Tage täglich ----------
// Die Seite wird bei jedem Lauf neu gebaut, deshalb holen wir den bisherigen Verlauf
// von der veröffentlichten Seite und hängen den neuen Stand an.
const HOURS = 72, DAYS = 90;
let hist = null;
try {
  if (process.env.HIST_SRC) hist = JSON.parse(await readFile(process.env.HIST_SRC, 'utf8'));
  else { const r = await fetch(PAGES + 'data/history.json', { headers: { 'User-Agent': UA } }); if (r.ok) hist = await r.json(); }
} catch { hist = null; }
if (!hist || hist.v !== 1) hist = null;
const fresh = out && out.updated && !out.error && out.rates && Object.keys(out.items || {}).length;
if (fresh) {
  if (!hist || hist.league !== out.league) hist = { v: 1, league: out.league, h: { t: [], r: [], p: {} }, d: { t: [], r: [], p: {} } };
  const now = new Date(out.updated);
  const add = (S, key, max) => {
    const same = S.t.length && S.t[S.t.length - 1] === key;
    if (!same) { S.t.push(key); S.r.push(null); for (const n in S.p) S.p[n].push(null); }
    const i = S.t.length - 1;
    S.r[i] = [out.rates.ex, out.rates.ch];
    for (const [n, it] of Object.entries(out.items)) {
      if (!S.p[n]) S.p[n] = new Array(S.t.length).fill(null);
      S.p[n][i] = +it.d.toPrecision(4);
    }
    const cut = Math.max(0, S.t.length - max);
    if (cut) { S.t.splice(0, cut); S.r.splice(0, cut); for (const n in S.p) S.p[n].splice(0, cut); }
    for (const n in S.p) if (S.p[n].every(x => x === null)) delete S.p[n];
  };
  add(hist.h, Math.floor(now.getTime() / 3600000) * 3600, HOURS);   // Stunde (Unix-Sekunden)
  add(hist.d, now.toISOString().slice(0, 10), DAYS);                  // Tag (UTC)
  hist.updated = out.updated;
}
if (hist) { await writeFile(DIR + '/history.json', JSON.stringify(hist)); console.log(`Verlauf: ${hist.h.t.length} Stunden, ${hist.d.t.length} Tage`); }
