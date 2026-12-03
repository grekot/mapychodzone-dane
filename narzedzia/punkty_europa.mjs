// Indeks nazw do wyszukiwania w całej Europie (build/punkty-europa.tsv.gz): szczyty, przełęcze,
// schroniska, chatki i wieże widokowe z nazwą. Aplikacja szuka w nim, gdy czegoś nie ma w punktach
// regionów (np. „Slemenova špica” w Słowenii). Tylko do czytania online (R2 przez Workera), jak szlaki Europy.
//
// Dane: plik OSM Europy (Geofabrik) przetworzony osmium (w Dockerze, jak w narzedzia/szlaki_europa.mjs):
//
//   osmium tags-filter europe-latest.osm.pbf n/natural=peak,saddle,volcano n/mountain_pass=yes \
//     nwr/tourism=alpine_hut,wilderness_hut nwr/man_made=tower -o punkty-europa.osm.pbf
//   osmium export punkty-europa.osm.pbf -f geojsonseq -o punkty-europa.geojsonseq
//   node narzedzia/punkty_europa.mjs punkty-europa.geojsonseq      # → build/punkty-europa.tsv.gz
//
// Format: tekst UTF-8 w gzip, wiersz na obiekt, pola rozdzielone tabulatorem:
//   typ  s szczyt, p przełęcz, h schronisko, c chatka, w wieża widokowa
//   n    nazwa (name:pl, potem name, z dwujęzycznej pierwsza)
//   o    nazwa oryginalna (name), gdy inna niż n, inaczej puste
//   e    wysokość w metrach albo puste
//   r    ranga 1–4 jak w narzedzia/punkty.mjs (szczyty według izolacji, reszta według typu)
//   lon, lat  z dokładnością 1e-4° (ok. 10 m)
// Wiersze: ważniejsze i wyższe najpierw.
//
// Dane: © OpenStreetMap contributors, licencja ODbL.

import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { createInterface } from 'node:readline';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { typPunktu, rangaSzczytu, odlegloscKm, wysokosc, PROGI_IZOLACJI } from './punkty.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const LITERA = { szczyt: 's', przelecz: 'p', schronisko: 'h', chatka: 'c', wieza: 'w' };
const RANGA_TYPU = { schronisko: 1, chatka: 2, wieza: 2, przelecz: 3 };

/** Środek geometrii: punkt albo średnia wierzchołków zewnętrznego pierścienia (schronisko jako budynek). */
function srodek(g) {
  if (!g) return null;
  if (g.type === 'Point') return g.coordinates;
  const linia =
    g.type === 'LineString' ? g.coordinates
    : g.type === 'Polygon' ? g.coordinates[0]
    : g.type === 'MultiPolygon' ? g.coordinates[0]?.[0]
    : null;
  if (!linia?.length) return null;
  let [x, y] = [0, 0];
  for (const [a, b] of linia) [x, y] = [x + a, y + b];
  return [x / linia.length, y / linia.length];
}

/** Cecha GeoJSON (tagi OSM we właściwościach) → obiekt indeksu albo null. */
export function obiekt(cecha) {
  const tags = cecha.properties || {};
  const t = tags.natural === 'volcano' ? 'szczyt' : typPunktu(tags);
  if (!LITERA[t]) return null;
  // bez polskiej nazwy z dwujęzycznej pierwsza („Mont Blanc / Monte Bianco” → „Mont Blanc”), jak na mapie
  const n = (tags['name:pl'] || (tags.name || '').split(' / ')[0]).trim();
  if (!n) return null;
  const p = srodek(cecha.geometry);
  if (!p) return null;
  const org = (tags.name || '').trim();
  return { t, n, o: org && org !== n ? org : '', e: wysokosc(tags.ele), lon: p[0], lat: p[1] };
}

/**
 * Izolacja szczytów (km do najbliższego wyższego, najwyżej do największego progu) na siatce,
 * bo szczytów w Europie są setki tysięcy: wystarczy wiedzieć, czy wyższy jest bliżej niż próg.
 */
export function izolacjeSiatka(szczyty) {
  const MAX = PROGI_IZOLACJI[0];
  const OKO = 0.1;
  const siatka = new Map();
  szczyty.forEach((p, i) => {
    const k = `${Math.floor(p.lon / OKO)}|${Math.floor(p.lat / OKO)}`;
    if (!siatka.has(k)) siatka.set(k, []);
    siatka.get(k).push(i);
  });
  return szczyty.map((p) => {
    if (p.e == null) return 0;
    const dy = Math.ceil(MAX / (OKO * 111));
    const dx = Math.ceil(MAX / (OKO * 111 * Math.max(0.1, Math.cos((p.lat * Math.PI) / 180))));
    const [cx, cy] = [Math.floor(p.lon / OKO), Math.floor(p.lat / OKO)];
    let min = Infinity;
    for (let i = -dx; i <= dx; i++) {
      for (let j = -dy; j <= dy; j++) {
        for (const k of siatka.get(`${cx + i}|${cy + j}`) || []) {
          const q = szczyty[k];
          if (q === p || q.e == null || q.e <= p.e) continue;
          const d = odlegloscKm(p.lat, p.lon, q.lat, q.lon);
          if (d < min) min = d;
        }
      }
    }
    return min;
  });
}

/** Obiekty → tekst TSV (bez powtórzeń: ten sam typ i nazwa w promieniu ok. 100 m). */
export function doTsv(obiekty) {
  const widziane = new Set();
  const lista = [];
  for (const o of obiekty) {
    const klucz = `${o.t}|${o.n}|${o.lat.toFixed(3)}|${o.lon.toFixed(3)}`;
    if (widziane.has(klucz)) continue;
    widziane.add(klucz);
    lista.push(o);
  }
  const szczyty = lista.filter((o) => o.t === 'szczyt');
  izolacjeSiatka(szczyty).forEach((d, i) => (szczyty[i].r = rangaSzczytu(d)));
  for (const o of lista) if (o.t !== 'szczyt') o.r = RANGA_TYPU[o.t] ?? 4;
  lista.sort((a, b) => a.r - b.r || (b.e ?? 0) - (a.e ?? 0));
  const czysc = (s) => s.replace(/[\t\r\n]+/g, ' ');
  return lista
    .map((o) => [LITERA[o.t], czysc(o.n), czysc(o.o), o.e ?? '', o.r, o.lon.toFixed(4), o.lat.toFixed(4)].join('\t'))
    .join('\n');
}

async function main() {
  const [plik] = process.argv.slice(2);
  if (!plik) {
    console.error('Użycie: node narzedzia/punkty_europa.mjs <punkty-europa.geojsonseq>');
    process.exit(1);
  }
  const obiekty = [];
  const linie = createInterface({ input: createReadStream(plik, 'utf8'), crlfDelay: Infinity });
  for await (const l of linie) {
    const s = l.replace(/^\x1e/, '').trim();
    if (!s) continue;
    const o = obiekt(JSON.parse(s));
    if (o) obiekty.push(o);
  }
  const tsv = doTsv(obiekty);
  const gz = gzipSync(Buffer.from(tsv, 'utf8'), { level: 9 });
  mkdirSync(resolve(ROOT, 'build'), { recursive: true });
  writeFileSync(resolve(ROOT, 'build/punkty-europa.tsv.gz'), gz);
  const ile = {};
  for (const w of tsv.split('\n')) ile[w[0]] = (ile[w[0]] ?? 0) + 1;
  console.log(`Punkty Europy: ${JSON.stringify(ile)}, ${(tsv.length / 1e6).toFixed(1)} MB tekstu, ${(gz.length / 1e6).toFixed(1)} MB gzip → build/punkty-europa.tsv.gz`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
