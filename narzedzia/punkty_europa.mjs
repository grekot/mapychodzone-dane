// Indeks nazw do wyszukiwania w całej Europie (build/punkty-europa.tsv.gz): szczyty, przełęcze,
// schroniska, chatki i wieże widokowe z nazwą, a także miejscowości (miasta, wsie, przysiółki).
// Aplikacja szuka w nim, gdy czegoś nie ma w punktach regionów (np. „Slemenova špica” w Słowenii,
// „Kranjska Gora”). Tylko do czytania online (R2 przez Workera), jak szlaki Europy.
//
// Dane: plik OSM Europy (Geofabrik) przetworzony osmium (w Dockerze, jak w narzedzia/szlaki_europa.mjs):
//
//   osmium tags-filter europe-latest.osm.pbf n/natural=peak,saddle,volcano n/mountain_pass=yes \
//     nwr/tourism=alpine_hut,wilderness_hut nwr/man_made=tower -o punkty-europa.osm.pbf
//   osmium export punkty-europa.osm.pbf -f geojsonseq -o punkty-europa.geojsonseq
//
// Miejscowości z wyciągów krajów Geofabrik (cała Europa to 36 GB, a miejscowości potrzebne tylko tam,
// gdzie są mapy): miasta, miasteczka i wsie z każdego kraju, przysiółki tylko z KRAJE_PRZYSIOLKI
// (w Europie jest ich ok. 740 tys., sama Francja 230 tys.: plik i pamięć telefonu urosłyby dwukrotnie):
//
//   osmium tags-filter poland-latest.osm.pbf n/place=city,town,village,hamlet -o m-poland.osm.pbf
//   osmium tags-filter france-latest.osm.pbf n/place=city,town,village -o m-france.osm.pbf   # itd.
//   osmium merge m-*.osm.pbf -o miejscowosci.osm.pbf
//   osmium export miejscowosci.osm.pbf -f geojsonseq -o miejscowosci.geojsonseq
//
//   node narzedzia/punkty_europa.mjs punkty-europa.geojsonseq miejscowosci.geojsonseq   # → build/punkty-europa.tsv.gz
//
// Format: tekst UTF-8 w gzip, wiersz na obiekt, pola rozdzielone tabulatorem:
//   typ  s szczyt, p przełęcz, h schronisko, c chatka, w wieża widokowa,
//        m miasto (place=city), t miasteczko (town), v wieś (village), o przysiółek (hamlet)
//   n    nazwa (name:pl, potem name, z dwujęzycznej pierwsza; u miejscowości też „Bolzano - Bozen” → „Bolzano”)
//   o    nazwa oryginalna (name), gdy inna niż n, inaczej puste
//   e    wysokość w metrach albo puste
//   r    ranga 1–4 jak w narzedzia/punkty.mjs (szczyty według izolacji, reszta według typu);
//        miejscowości według liczby mieszkańców (100 tys., 10 tys., 1000), bez niej według rodzaju
//   lon, lat  z dokładnością 1e-4° (ok. 10 m), miejscowości 1e-3° (ok. 100 m)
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

const LITERA = {
  szczyt: 's', przelecz: 'p', schronisko: 'h', chatka: 'c', wieza: 'w',
  miasto: 'm', miasteczko: 't', wies: 'v', przysiolek: 'o',
};
const RANGA_TYPU = { schronisko: 1, chatka: 2, wieza: 2, przelecz: 3, miasto: 1, miasteczko: 2, wies: 3, przysiolek: 4 };

/** place=… → rodzaj miejscowości. */
const MIEJSCOWOSCI = { city: 'miasto', town: 'miasteczko', village: 'wies', hamlet: 'przysiolek' };
const MIEJSCOWOSC = new Set(Object.values(MIEJSCOWOSCI));

/** Kraje (nazwy wyciągów Geofabrik), z których bierzemy też przysiółki. */
export const KRAJE_PRZYSIOLKI = ['poland', 'slovakia', 'czech-republic', 'slovenia', 'austria', 'switzerland'];

/** Filtr osmium tags-filter miejscowości dla wyciągu kraju (przysiółki tylko z KRAJE_PRZYSIOLKI). */
export function filtrMiejscowosci(kraj) {
  return `n/place=city,town,village${KRAJE_PRZYSIOLKI.includes(kraj) ? ',hamlet' : ''}`;
}

/** Liczba mieszkańców z tagu population („26 000”, „26,000”, „1.234”, „~500”) albo null. */
export function ludnosc(tag) {
  if (tag == null) return null;
  let s = String(tag).replace(/[\s~≈+]/g, '');
  if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  const m = /^\d+/.exec(s);
  return m ? Number(m[0]) : null;
}

/** Ranga miejscowości: według liczby mieszkańców, bez niej według rodzaju (miasto 1 … przysiółek 4). */
export function rangaMiejscowosci(t, ludzi) {
  if (ludzi == null) return RANGA_TYPU[t];
  return ludzi >= 100_000 ? 1 : ludzi >= 10_000 ? 2 : ludzi >= 1000 ? 3 : 4;
}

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

const LACINSKA = /[A-Za-zÀ-ɏ]/;

/** Cecha GeoJSON (tagi OSM we właściwościach) → obiekt indeksu albo null. */
export function obiekt(cecha) {
  const tags = cecha.properties || {};
  const t = tags.natural === 'volcano' ? 'szczyt' : (typPunktu(tags) ?? MIEJSCOWOSCI[tags.place]);
  if (!LITERA[t]) return null;
  // bez polskiej nazwy z dwujęzycznej pierwsza („Mont Blanc / Monte Bianco” → „Mont Blanc”), jak na mapie;
  // miejscowości w Południowym Tyrolu: „Castelrotto - Kastelruth” → „Castelrotto”
  const miejscowosc = MIEJSCOWOSC.has(t);
  let n = (tags['name:pl'] || (tags.name || '').split(miejscowosc ? / \/ | - / : ' / ')[0]).trim();
  if (!n) return null;
  // nazwa tylko cyrylicą czy po grecku („Яремче”): aplikacja szuka po literach łacińskich,
  // więc angielska albo międzynarodowa, a oryginalna zostaje w „o”
  if (!LACINSKA.test(n)) {
    const lac = [tags['name:en'], tags.int_name, tags['name:uk-Latn'], tags['name:ru-Latn']].find((x) => x && LACINSKA.test(x));
    if (lac) n = lac.split(' / ')[0].trim();
  }
  const p = srodek(cecha.geometry);
  if (!p) return null;
  const org = (tags.name || '').trim();
  const o = { t, n, o: org && org !== n ? org : '', e: wysokosc(tags.ele), lon: p[0], lat: p[1] };
  if (miejscowosc) o.r = rangaMiejscowosci(t, ludnosc(tags.population));
  return o;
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
  // miejscowości mają rangę z obiekt() (liczba mieszkańców)
  for (const o of lista) if (o.t !== 'szczyt') o.r ??= RANGA_TYPU[o.t] ?? 4;
  lista.sort((a, b) => a.r - b.r || (b.e ?? 0) - (a.e ?? 0));
  const czysc = (s) => s.replace(/[\t\r\n]+/g, ' ');
  return lista
    .map((o) => {
      const d = MIEJSCOWOSC.has(o.t) ? 3 : 4; // środek miejscowości z dokładnością ok. 100 m wystarczy
      return [LITERA[o.t], czysc(o.n), czysc(o.o), o.e ?? '', o.r, o.lon.toFixed(d), o.lat.toFixed(d)].join('\t');
    })
    .join('\n');
}

async function main() {
  const pliki = process.argv.slice(2);
  if (!pliki.length) {
    console.error('Użycie: node narzedzia/punkty_europa.mjs <punkty-europa.geojsonseq> [miejscowosci.geojsonseq]');
    process.exit(1);
  }
  const obiekty = [];
  for (const plik of pliki) {
    const linie = createInterface({ input: createReadStream(plik, 'utf8'), crlfDelay: Infinity });
    for await (const l of linie) {
      const s = l.replace(/^\x1e/, '').trim();
      if (!s) continue;
      const o = obiekt(JSON.parse(s));
      if (o) obiekty.push(o);
    }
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
