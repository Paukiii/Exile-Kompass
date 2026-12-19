// Neues von GGG: die neuesten Threads aus den offiziellen PoE2-Foren
//   2211 = Ankündigungen (News & Spielstatus), 2212 = Patchnotes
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
    out.push({ id, title, url: `https://www.pathofexile.com/forum/view-thread/${id}`, date: isNaN(t) ? null : new Date(t).toISOString(), kind: /patch notes|hotfix|restart|patch\b/i.test(title) ? 'patch' : kind });
  }
  return out;
}

let prev = null;
try { prev = process.env.NEWS_SRC ? JSON.parse(await readFile(process.env.NEWS_SRC, 'utf8')) : await (await fetch(PAGES + 'data/news.json', { headers: { 'User-Agent': UA } })).json(); } catch { prev = null; }

const all = [];
let ok = 0;
for (const [id, kind] of FORUMS) {
  try {
    const html = process.env.FORUM_DIR ? await readFile(`${process.env.FORUM_DIR}/${id}.html`, 'utf8')
      : await (async () => { const r = await fetch(BASE + id, { headers: { 'User-Agent': UA, Accept: 'text/html' } }); if (!r.ok) throw new Error(r.status); return r.text(); })();
    const items = parseForum(html, kind);
    if (items.length) { ok++; all.push(...items); }
    console.log(`Forum ${id}: ${items.length} Threads`);
  } catch (e) { console.warn(`Forum ${id} nicht geladen:`, e.message); }
}
// Neueste zuerst (Thread-Nummern steigen mit der Zeit), doppelte raus
const byId = new Map();
for (const it of [...all, ...(ok < FORUMS.length && prev?.items ? prev.items : [])]) if (!byId.has(it.id)) byId.set(it.id, it);
const items = [...byId.values()].sort((a, b) => b.id - a.id).slice(0, KEEP);
const out = items.length ? { updated: new Date().toISOString(), items } : (prev || { updated: null, items: [] });
await mkdir(OUT.split('/').slice(0, -1).join('/') || '.', { recursive: true });
await writeFile(OUT, JSON.stringify(out));
console.log(`News: ${out.items.length} Einträge`);
