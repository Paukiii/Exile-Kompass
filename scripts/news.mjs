// Neues von GGG für Path of Exile 2, aus zwei Quellen:
//   1) Steam-News-Schnittstelle (offiziell, JSON) – GGG veröffentlicht dort Ankündigungen und Patchnotes
//   2) die alten PoE2-Foren auf pathofexile.com (2211 Ankündigungen, 2212 Patchnotes) –
//      seit dem Full Release gesperrt, bleiben aber als Rückfall-Quelle
// Schreibt data/news.json: { updated, items:[{ id, title, url, date, kind }] }
// Fällt beim Abruf etwas aus, bleibt die zuletzt veröffentlichte Liste erhalten.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const REPO = process.env.GITHUB_REPOSITORY || 'local/exile-kompass';
const UA = `exile-kompass/1.0 (+https://github.com/${REPO})`;
const [owner, repo] = REPO.split('/');
const PAGES = process.env.PAGES_URL || `https://${owner.toLowerCase()}.github.io/${repo}/`;
const BASE = process.env.FORUM_BASE || 'https://www.pathofexile.com/forum/view-forum/';
const OUT = process.env.OUT_NEWS || 'data/news.json';
const FORUMS = [['2211', 'news'], ['2212', 'patch']];
const KEEP = 12;
const STEAM = process.env.STEAM_URL || 'https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=2694490&count=20&maxlength=600&feeds=steam_community_announcements';
// Kurzfassung: Markup (BBCode, HTML, Steam-Platzhalter, Links) raus, ~220 Zeichen bis Satz- oder Wortende
export function summarize(raw) {
  if (!raw) return null;
  let t = dec(String(raw)
    .replace(/\{STEAM_CLAN_IMAGE\}[^\s]*/g, ' ').replace(/\[img[^\]]*\][\s\S]*?\[\/img\]/gi, ' ').replace(/\[previewyoutube[^\]]*\][\s\S]*?\[\/previewyoutube\]/gi, ' ')
    .replace(/\[\/?[a-z0-9*]+(?:=[^\]]*)?\]/gi, ' ').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/https?:\/\/\S+/g, ' '));
  t = t.replace(/([.!?])(?=[A-Z])/g, '$1 ').replace(/\s*\.\.\.\s*$/, '').trim();   // „been!At“ → „been! At“
  if (t.length < 25) return null;
  if (t.length <= 230) return t;
  const cut = t.slice(0, 230), dot = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return dot > 90 ? cut.slice(0, dot + 1) : cut.replace(/\s+\S*$/, '') + ' …';
}
const kindOf = (title, dflt) => /patch notes|hotfix|restart|patch\b|\b\d+\.\d+\.\d+[a-z]?\b/i.test(title) ? 'patch' : dflt;

const dec = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&mdash;/g, '—').replace(/&ndash;/g, '–').replace(/&hellip;/g, '…').replace(/&[lr]squo;/g, "'").replace(/&[lr]dquo;/g, '"').replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();
const DATE = /([A-Z][a-z]{2} \d{1,2}, \d{4},? \d{1,2}:\d{2}(?::\d{2})? ?[AP]M)/;

// Aus der Forum-Seite: jeder Thread-Link mit Titel (Seitenzahlen-Links „1“, „2“ … zählen nicht),
// dazu das erste Datum, das danach steht (= Erstellungsdatum des Threads).
export function parseForum(html, kind) {
  const out = [], seen = new Set();
  const re = /href="(?:https?:\/\/[^"]*)?\/forum\/view-thread\/(\d+)(?:\/page\/\d+)?"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const id = +m[1], title = dec(m[2].replace(/<[^>]+>/g, ''));
    if (!title || /^\d+$/.test(title) || seen.has(id)) continue;
    seen.add(id);
    const after = html.slice(re.lastIndex, re.lastIndex + 1500).replace(/<[^>]+>/g, ' ');
    const d = after.match(DATE);
    const t = d ? Date.parse(d[1].replace(',', '').replace(/(\d{4}),/, '$1')) : NaN;
    out.push({ id, title, url: `https://www.pathofexile.com/forum/view-thread/${id}`, date: isNaN(t) ? null : new Date(t).toISOString(), kind: kindOf(title, kind) });
  }
  return out;
}

let prev = null;
try { prev = process.env.NEWS_SRC ? JSON.parse(await readFile(process.env.NEWS_SRC, 'utf8')) : await (await fetch(PAGES + 'data/news.json', { headers: { 'User-Agent': UA } })).json(); } catch { prev = null; }

const all = [];
let ok = 0, tried = 0;
// 1) Steam
tried++;
try {
  const j = process.env.STEAM_FILE ? JSON.parse(await readFile(process.env.STEAM_FILE, 'utf8'))
    : await (async () => { const r = await fetch(STEAM, { headers: { 'User-Agent': UA } }); if (!r.ok) throw new Error(r.status); return r.json(); })();
  const st = (j.appnews?.newsitems || []).filter(n => n.title && n.url).map(n => ({
    id: 's' + n.gid, title: dec(n.title), url: /^\d+$/.test(String(n.gid)) ? `https://store.steampowered.com/news/app/2694490/view/${n.gid}` : n.url,   // offizieller Steam-Link statt Download-Server
    date: n.date ? new Date(n.date * 1000).toISOString() : null, kind: kindOf(n.title, 'news'), sum: summarize(n.contents) }));
  if (st.length) { ok++; all.push(...st); }
  console.log(`Steam: ${st.length} Einträge`);
} catch (e) { console.warn('Steam nicht geladen:', e.message); }
// 2) alte Foren
for (const [id, kind] of FORUMS) {
  tried++;
  try {
    const html = process.env.FORUM_DIR ? await readFile(`${process.env.FORUM_DIR}/${id}.html`, 'utf8')
      : await (async () => { const r = await fetch(BASE + id, { headers: { 'User-Agent': UA, Accept: 'text/html' } }); if (!r.ok) throw new Error(r.status); return r.text(); })();
    const items = parseForum(html, kind);
    if (items.length) { ok++; all.push(...items); }
    console.log(`Forum ${id}: ${items.length} Threads`);
  } catch (e) { console.warn(`Forum ${id} nicht geladen:`, e.message); }
}
// Doppelte raus (gleicher Titel aus Steam und Forum), neueste zuerst nach Datum
const norm = t => t.toLowerCase().replace(/[^a-z0-9]+/g, '');
const byKey = new Map();
for (const it of [...all, ...(ok < tried && prev?.items ? prev.items : [])]) { const k = norm(it.title); if (!byKey.has(k)) byKey.set(k, it); }
// Sicherheit: nur https-Links zu GGG/Steam, Texte begrenzt
const okUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' && /(^|\.)(pathofexile\.com|pathofexile2\.com|steampowered\.com|steamcommunity\.com)$/.test(x.hostname); } catch { return false; } };
for (const [k, it] of byKey) { if (!okUrl(it.url) || !it.title) { byKey.delete(k); continue; } it.title = String(it.title).replace(/[\u0000-\u001f]/g, ' ').slice(0, 200); }
const items = [...byKey.values()].sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0)).slice(0, KEEP);
// Forum-Einträge ohne Kurzfassung: ersten Beitrag holen (höchstens 6 pro Lauf, Ergebnis wird gemerkt)
const known = new Map((prev?.items || []).filter(x => x.sum).map(x => [String(x.id), x.sum]));
let fetched = 0;
for (const it of items) {
  if (it.sum) continue;
  if (known.has(String(it.id))) { it.sum = known.get(String(it.id)); continue; }
  if (String(it.id).startsWith('s') || fetched >= 6) continue;
  fetched++;
  try {
    const html = process.env.FORUM_DIR ? await readFile(`${process.env.FORUM_DIR}/t${it.id}.html`, 'utf8')
      : await (async () => { const r = await fetch(it.url, { headers: { 'User-Agent': UA, Accept: 'text/html' } }); if (!r.ok) throw new Error(r.status); return r.text(); })();
    const m = html.match(/<div class="content">([\s\S]*?)<\/div>/);
    it.sum = summarize(m ? m[1] : null);
  } catch (e) { console.warn('Beitrag nicht geladen:', it.id, e.message); }
}
// Titel nicht doppelt: fängt die Kurzfassung mit dem Titel an, wird er abgeschnitten
for (const it of items) {
  if (!it.sum) continue;
  for (const t of [it.title, it.title.replace(/\s*patch notes$/i, '')]) {
    if (t.length > 3 && it.sum.toLowerCase().startsWith(t.toLowerCase())) { it.sum = it.sum.slice(t.length).replace(/^[\s:—–-]*(patch notes)?[\s:—–-]*/i, '').trim(); break; }
  }
  it.sum = String(it.sum).replace(/[\u0000-\u001f]/g, ' ').slice(0, 400).replace(/\s+(here|hier)\s*:\s*/gi, '. ').replace(/\.\s*\./g, '.').trim() || null;
  if (it.sum && it.sum.length < 25) it.sum = null;
}
const out = items.length ? { updated: new Date().toISOString(), items } : (prev || { updated: null, items: [] });
await mkdir(OUT.split('/').slice(0, -1).join('/') || '.', { recursive: true });
await writeFile(OUT, JSON.stringify(out));
console.log(`News: ${out.items.length} Einträge`);
