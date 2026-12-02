// Szlaki piesze całej Europy jako jedna warstwa kafelków (build/szlaki-europa.pmtiles) – mapa online
// poza regionami, zamiast obrazków Waymarked Trails (prośba z 2.12.2026: grube pasy i tabliczki).
// Te same właściwości i kolory co szlaki regionów (narzedzia/szlaki.mjs → doGeojson), kafelki z8–14
// jak w narzedzia/szlaki_kafelki.mjs (warstwa „szlaki”), więc styl rysuje je tak samo.
//
// Dane: plik OSM Europy (Geofabrik, ok. 36 GB) przetworzony osmium (w Dockerze, obraz z osmium-tool):
//
//   osmium tags-filter europe-latest.osm.pbf r/route=hiking,foot -o szlaki-europa.osm.pbf
//   osmium add-locations-to-ways szlaki-europa.osm.pbf -o szlaki-europa-wsp.osm.pbf
//   osmium cat szlaki-europa-wsp.osm.pbf -t way -t relation \
//     -f opl,add_metadata=false,locations_on_ways=true -o szlaki-europa.opl
//   node narzedzia/szlaki_europa.mjs dziel szlaki-europa.opl <katalog-opl>
//   node narzedzia/szlaki_europa.mjs kafelki <katalog-opl>          # → build/szlaki-europa.pmtiles (+ .json z zasięgiem)
//
// Komórki to kafelki z6 (ok. 5,6°): każda daje swoje kafelki z8–14 w całości, więc całej Europy
// nie trzeba trzymać w pamięci. Komórka dostaje drogi, które choć trochę na nią zachodzą (z zapasem
// ZAPAS, bo kafelek przy krawędzi potrzebuje linii zza niej), i relacje tych dróg. Dzieli skrypt,
// nie `osmium extract`: ten dla każdej komórki trzyma zbiory węzłów i przy kilkunastu komórkach
// naraz brakowało mu 15 GB pamięci. OPL: https://osmcode.org/opl-file-format/
//
// Dane: © OpenStreetMap contributors, licencja ODbL.

import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { doGeojson } from './szlaki.mjs';
import { kafelkiSzlakow, ZOOM_MIN, ZOOM_MAX } from './szlaki_kafelki.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const Z_KOMORKI = 6;
const ZAPAS = 0.05;

/** Granice kafelka z/x/y: [zachód, południe, wschód, północ]. */
export function granice(z, x, y) {
  const n = 2 ** z;
  const lat = (t) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * t) / n))) * 180) / Math.PI;
  return [(x / n) * 360 - 180, lat(y + 1), ((x + 1) / n) * 360 - 180, lat(y)];
}

/** Numer komórki z6 (x, y) dla długości i szerokości geograficznej. */
function komorkaX(lon) {
  const N = 2 ** Z_KOMORKI;
  return Math.max(0, Math.min(N - 1, Math.floor(((lon + 180) / 360) * N)));
}
function komorkaY(lat) {
  const N = 2 ** Z_KOMORKI;
  const r = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return Math.max(0, Math.min(N - 1, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * N)));
}

/** Komórki z6 (x * 64 + y), na które zachodzi prostokąt [w, s, e, n] powiększony o ZAPAS. */
export function komorkiProstokata([w, s, e, n]) {
  const wynik = [];
  for (let x = komorkaX(w - ZAPAS); x <= komorkaX(e + ZAPAS); x++) {
    for (let y = komorkaY(n + ZAPAS); y <= komorkaY(s - ZAPAS); y++) wynik.push(x * 2 ** Z_KOMORKI + y);
  }
  return wynik;
}

/**
 * Jeden plik OPL (drogi ze współrzędnymi, potem relacje – kolejność z osmium) → pliki komórek
 * <katalog>/z6-x-y.opl: droga do każdej komórki, na którą zachodzi, relacja tam, gdzie jej drogi.
 */
export async function dziel(plikOpl, katalog) {
  mkdirSync(katalog, { recursive: true });
  for (const p of readdirSync(katalog)) if (/^z6-\d+-\d+\.opl$/.test(p)) rmSync(join(katalog, p));
  const N = 2 ** Z_KOMORKI;
  const bufory = new Map();
  let wBuforach = 0;
  const oproznij = () => {
    for (const [k, linie] of bufory) appendFileSync(join(katalog, `z6-${Math.floor(k / N)}-${k % N}.opl`), linie.join(''));
    bufory.clear();
    wBuforach = 0;
  };
  const dopisz = (k, linia) => {
    if (!bufory.has(k)) bufory.set(k, []);
    bufory.get(k).push(linia, '\n');
    wBuforach += linia.length;
    if (wBuforach > 256e6) oproznij();
  };
  // komórki dróg: jedna liczba albo tablica (długa droga na granicy komórek)
  const komorkiDrog = new Map();
  let [drog, relacji] = [0, 0];
  const linie = createInterface({ input: createReadStream(plikOpl, 'utf8'), crlfDelay: Infinity });
  for await (const linia of linie) {
    if (linia[0] === 'w') {
      let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const m of linia.matchAll(/x(-?[\d.]+)y(-?[\d.]+)/g)) {
        const lon = Number(m[1]), lat = Number(m[2]);
        if (lon < w) w = lon;
        if (lon > e) e = lon;
        if (lat < s) s = lat;
        if (lat > n) n = lat;
      }
      if (w === Infinity) continue;
      const k = komorkiProstokata([w, s, e, n]);
      komorkiDrog.set(Number(linia.slice(1, linia.indexOf(' '))), k.length === 1 ? k[0] : k);
      for (const x of k) dopisz(x, linia);
      if (++drog % 500000 === 0) console.log(`  ${drog} dróg`);
    } else if (linia[0] === 'r') {
      const k = new Set();
      for (const m of linia.matchAll(/[ ,M]w(\d+)@/g)) {
        const c = komorkiDrog.get(Number(m[1]));
        if (c === undefined) continue;
        if (typeof c === 'number') k.add(c);
        else for (const x of c) k.add(x);
      }
      for (const x of k) dopisz(x, linia);
      relacji++;
    }
  }
  oproznij();
  console.log(`Podział: ${drog} dróg, ${relacji} relacji → ${readdirSync(katalog).length} komórek w ${katalog}`);
}

/** Tekst z OPL: %XXXX% (kod Unicode szesnastkowo) zamiast spacji, przecinka, = itd. */
export function odkoduj(t) {
  return t.includes('%') ? t.replace(/%([0-9a-fA-F]+)%/g, (_, h) => String.fromCodePoint(parseInt(h, 16))) : t;
}

function tagi(pole) {
  const wynik = {};
  if (!pole) return wynik;
  for (const para of pole.split(',')) {
    const i = para.indexOf('=');
    if (i > 0) wynik[odkoduj(para.slice(0, i))] = odkoduj(para.slice(i + 1));
  }
  return wynik;
}

/**
 * Plik OPL (drogi ze współrzędnymi węzłów, relacje) → obiekty jak z Overpass `out geom`
 * (relacje z członkami i ich geometrią), które rozumie doGeojson z narzedzia/szlaki.mjs.
 */
export async function czytajOpl(plik) {
  const drogi = new Map();
  const relacje = [];
  const linie = createInterface({ input: createReadStream(plik, 'utf8'), crlfDelay: Infinity });
  for await (const linia of linie) {
    const typ = linia[0];
    if (typ !== 'w' && typ !== 'r') continue;
    const pola = linia.split(' ');
    const id = Number(pola[0].slice(1));
    const pole = (z) => pola.find((p) => p[0] === z)?.slice(1) ?? '';
    if (typ === 'w') {
      const wsp = [];
      for (const n of pole('N').split(',')) {
        const m = /x(-?[\d.]+)y(-?[\d.]+)/.exec(n);
        if (m) wsp.push({ lon: Number(m[1]), lat: Number(m[2]) });
      }
      if (wsp.length >= 2) drogi.set(id, wsp);
    } else {
      const czlonkowie = [];
      for (const c of pole('M').split(',')) {
        if (!c) continue;
        const at = c.indexOf('@');
        czlonkowie.push({ type: { n: 'node', w: 'way', r: 'relation' }[c[0]], ref: Number(c.slice(1, at)), role: odkoduj(c.slice(at + 1)) });
      }
      relacje.push({ id, tags: tagi(pole('T')), czlonkowie });
    }
  }
  return {
    elements: relacje.map((r) => ({
      type: 'relation',
      id: r.id,
      tags: r.tags,
      members: r.czlonkowie.map((c) => (c.type === 'way' && drogi.has(c.ref) ? { ...c, geometry: drogi.get(c.ref) } : c)),
    })),
  };
}

/** Prostokąt [w, s, e, n] współrzędnych linii (LineString, MultiLineString). */
function ramka(f) {
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  const linie = f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.coordinates;
  for (const l of linie) {
    for (const [lon, lat] of l) {
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  }
  return [w, s, e, n];
}

/**
 * Kafelki z8–14 jednej komórki z6 (tylko leżące w niej, bez sąsiednich z wycinka z zapasem).
 * Po kawałku z8 (16 na komórkę), każdy z własnym indeksem geojson-vt: indeks całej komórki
 * w Alpach czy Czechach (kilkaset MB OPL) to cała piramida z8–14 w pamięci, ponad 10 GB.
 */
export function* kafelkiKomorki(geojson, x6, y6) {
  const d = 2 ** (ZOOM_MIN - Z_KOMORKI);
  const ramki = geojson.features.map(ramka);
  for (let x8 = x6 * d; x8 < (x6 + 1) * d; x8++) {
    for (let y8 = y6 * d; y8 < (y6 + 1) * d; y8++) {
      const b = granice(ZOOM_MIN, x8, y8);
      const m = (b[2] - b[0]) * 0.05; // więcej niż bufor kafelka (64/4096)
      const features = geojson.features.filter(
        (_, i) => ramki[i][0] <= b[2] + m && ramki[i][2] >= b[0] - m && ramki[i][1] <= b[3] + m && ramki[i][3] >= b[1] - m,
      );
      if (!features.length) continue;
      for (const k of kafelkiSzlakow({ type: 'FeatureCollection', features }, b)) {
        const [z, x, y] = k;
        if (x >> (z - ZOOM_MIN) === x8 && y >> (z - ZOOM_MIN) === y8) yield k;
      }
    }
  }
}

async function zbudujKafelki(katalog) {
  const mbtiles = resolve(ROOT, 'build/szlaki-europa.mbtiles');
  const pmtiles = resolve(ROOT, 'build/szlaki-europa.pmtiles');
  rmSync(mbtiles, { force: true });
  const db = new DatabaseSync(mbtiles);
  db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB); CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);');
  const wstaw = db.prepare('INSERT INTO tiles VALUES (?, ?, ?, ?)');
  const pliki = readdirSync(katalog).filter((p) => /^z6-\d+-\d+\.opl$/.test(p));
  let [ile, bajty, szlakow] = [0, 0, 0];
  const zasieg = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [k, plik] of pliki.entries()) {
    const [, x6, y6] = plik.match(/^z6-(\d+)-(\d+)/).map(Number);
    if (statSync(join(katalog, plik)).size === 0) continue;
    const gj = doGeojson(await czytajOpl(join(katalog, plik)));
    delete gj._odcinki;
    if (!gj.features.length) continue;
    let wKomorce = 0;
    db.exec('BEGIN');
    for (const [z, x, y, gz] of kafelkiKomorki(gj, x6, y6)) {
      wstaw.run(z, x, 2 ** z - 1 - y, gz);
      bajty += gz.length;
      wKomorce++;
    }
    db.exec('COMMIT');
    ile += wKomorce;
    szlakow += new Set(gj.features.map((f) => f.properties.id)).size;
    const [gw, gs, ge, gn] = granice(Z_KOMORKI, x6, y6);
    [zasieg[0], zasieg[1], zasieg[2], zasieg[3]] = [Math.min(zasieg[0], gw), Math.min(zasieg[1], gs), Math.max(zasieg[2], ge), Math.max(zasieg[3], gn)];
    console.log(`  ${k + 1}/${pliki.length} ${plik}: ${wKomorce} kafelków, razem ${(bajty / 1e6).toFixed(0)} MB`);
  }
  const metadane = {
    name: 'szlaki-europa',
    format: 'pbf',
    type: 'overlay',
    minzoom: String(ZOOM_MIN),
    maxzoom: String(ZOOM_MAX),
    bounds: zasieg.map((v) => v.toFixed(4)).join(','),
    attribution: '© OpenStreetMap contributors',
    json: JSON.stringify({
      vector_layers: [
        {
          id: 'szlaki',
          fields: { k: 'String', i: 'Number', n: 'Number', s: 'String', r: 'String', w: 'String', id: 'Number' },
          minzoom: ZOOM_MIN,
          maxzoom: ZOOM_MAX,
        },
      ],
    }),
  };
  const meta = db.prepare('INSERT INTO metadata VALUES (?, ?)');
  for (const [k, v] of Object.entries(metadane)) meta.run(k, v);
  db.close();
  rmSync(pmtiles, { force: true });
  execFileSync(process.env.PMTILES || 'pmtiles', ['convert', mbtiles, pmtiles], { stdio: 'inherit' });
  rmSync(mbtiles, { force: true });
  // zasięg dla katalogu (narzedzia/katalog.mjs → szlakiEuropa.bbox)
  writeFileSync(resolve(ROOT, 'build/szlaki-europa.json'), JSON.stringify({ bbox: zasieg.map((v) => Number(v.toFixed(4))) }));
  console.log(`Szlaki Europy: ${ile} kafelków, ok. ${szlakow} szlaków (z powtórzeniami na granicach komórek), ${(statSync(pmtiles).size / 1e6).toFixed(0)} MB PMTiles`);
}

async function main() {
  const [polecenie, a, b] = process.argv.slice(2);
  if (polecenie === 'dziel' && a && b) {
    await dziel(a, b);
  } else if (polecenie === 'kafelki' && a) {
    if (!existsSync(a)) throw new Error(`Nie ma katalogu ${a}`);
    await zbudujKafelki(a);
  } else {
    console.error('Użycie: node narzedzia/szlaki_europa.mjs dziel <plik.opl> <katalog-opl> | kafelki <katalog-opl>');
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
