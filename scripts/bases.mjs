// Gültige Itemnamen (Basistypen) des Spiels für den Namens-Check im Lootfilter.
// Hintergrund: Steht im Filter ein Name, den PoE2 nicht kennt, lehnt das Spiel den GANZEN Filter ab
// (so geschehen mit „Crimson Copper“ nach dem Full Release).
// Quellen: RePoE-Daten (aus den Spieldateien erzeugt) + die aktuell gehandelten Namen von poe.ninja.
// Schreibt data/bases.json: { updated, n, hash, names:[…] }. Bei Ausfall bleibt die letzte Liste erhalten.
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const REPO = process.env.GITHUB_REPOSITORY || 'local/exile-kompass';
const UA = `exile-kompass/1.0 (+https://github.com/${REPO})`;
const [owner, repo] = REPO.split('/');
const PAGES = process.env.PAGES_URL || `https://${owner.toLowerCase()}.github.io/${repo}/`;
const URLS = (process.env.BASES_URLS || 'https://repoe-fork.github.io/poe2/base_items.min.json https://repoe-fork.github.io/poe2/base_items.json').split(' ');
const OUT = process.env.OUT_BASES || 'data/bases.json';
const PRICES = process.env.PRICES || 'data/prices.json';

// Sicherheit: nur „normale“ Namen (keine Anführungszeichen, Spitzklammern, Steuerzeichen; max. 100 Zeichen)
const OKNAME = n => typeof n === 'string' && /^[^"<>\r\n\t\u0000-\u001f]{1,100}$/.test(n);
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

let names = null;
for (const u of URLS) {
  try {
    const b = process.env.BASES_FILE ? JSON.parse(await readFile(process.env.BASES_FILE, 'utf8'))
      : await (async () => { const r = await fetch(u, { headers: { 'User-Agent': UA } }); if (!r.ok) throw new Error(r.status); return r.json(); })();
    const entries = Array.isArray(b) ? b.map(x => [x.id || x.metadata_id, x]) : Object.entries(b);
    const set = new Set();
    for (const [id, x] of entries) {
      if (!x || !x.name || !String(id).startsWith('Metadata/Items/')) continue;
      if (x.release_state && x.release_state !== 'released') continue;   // „legacy“/„unreleased“ gibt es im Spiel nicht (mehr)
      if (OKNAME(x.name)) set.add(x.name);
    }
    if (set.size > 1000) { names = set; console.log(`Basisnamen: ${set.size} aus ${u}`); break; }
  } catch (e) { console.warn('Basisnamen nicht geladen:', u, e.message); }
}
if (names) {
  try { for (const n of Object.keys(JSON.parse(await readFile(PRICES, 'utf8')).items || {})) if (OKNAME(n)) names.add(n); } catch {}
}
let out;
if (names) {
  const list = [...names].sort();
  out = { updated: new Date().toISOString(), n: list.length, hash: hash(list.join('\n')), names: list };
} else {
  try { out = process.env.BASES_SRC ? JSON.parse(await readFile(process.env.BASES_SRC, 'utf8')) : await (await fetch(PAGES + 'data/bases.json', { headers: { 'User-Agent': UA } })).json(); } catch { out = null; }
  if (!out || !Array.isArray(out.names)) out = { updated: null, n: 0, hash: null, names: [] };
  console.log('Basisnamen: letzte Liste behalten');
}
await mkdir(OUT.split('/').slice(0, -1).join('/') || '.', { recursive: true });
await writeFile(OUT, JSON.stringify(out));
console.log(`bases.json: ${out.n} Namen`);
