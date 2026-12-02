// Szlaki piesze całej Europy jako jedna warstwa kafelków (build/szlaki-europa.pmtiles) – mapa online
// poza regionami, zamiast obrazków Waymarked Trails (prośba z 2.12.2026: grube pasy i tabliczki).
// Te same właściwości i kolory co szlaki regionów (narzedzia/szlaki.mjs → doGeojson), kafelki z8–14
// jak w narzedzia/szlaki_kafelki.mjs (warstwa „szlaki”), więc styl rysuje je tak samo.
//
// Dane: plik OSM Europy (Geofabrik, ok. 36 GB) przetworzony osmium (w Dockerze, obraz z osmium-tool):
//
//   osmium tags-filter europe-latest.osm.pbf r/route=hiking,foot -o szlaki-europa.osm.pbf
//   osmium add-locations-to-ways -n szlaki-europa.osm.pbf -o szlaki-europa-wsp.osm.pbf
//   node narzedzia/szlaki_europa.mjs komorki <plik-osm.pbf> <katalog-opl> > komorki.json
//   osmium extract -c komorki.json -s complete_ways szlaki-europa-wsp.osm.pbf
//   node narzedzia/szlaki_europa.mjs kafelki <katalog-opl>          # → build/szlaki-europa.pmtiles (+ .json z zasięgiem)
//
// Komórki to kafelki z6 (ok. 5,6°): każda daje swoje kafelki z8–14 w całości, więc całej Europy
// nie trzeba trzymać w pamięci. Wycinek komórki jest trochę większy (ZAPAS), bo kafelek przy
// krawędzi potrzebuje linii zza niej. OPL: https://osmcode.org/opl-file-format/
//
// Dane: © OpenStreetMap contributors, licencja ODbL.

import { createReadStream, existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

/** Konfiguracja `osmium extract -c`: komórki z6 obejmujące [bbox], wyjście <katalog>/z6-x-y.opl. */
export function komorki(bbox, katalog) {
  const [w, s, e, n] = bbox;
  const N = 2 ** Z_KOMORKI;
  const kx = (lon) => Math.min(N - 1, Math.floor(((lon + 180) / 360) * N));
  const ky = (lat) => {
    const r = (lat * Math.PI) / 180;
    return Math.min(N - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * N)));
  };
  const extracts = [];
  for (let x = kx(w); x <= kx(e); x++) {
    for (let y = ky(n); y <= ky(s); y++) {
      const [gw, gs, ge, gn] = granice(Z_KOMORKI, x, y);
      extracts.push({
        output: `z${Z_KOMORKI}-${x}-${y}.opl`,
        output_format: 'opl,add_metadata=false',
        bbox: [gw - ZAPAS, Math.max(-85, gs - ZAPAS), ge + ZAPAS, Math.min(85, gn + ZAPAS)],
      });
    }
  }
  return { directory: katalog, extracts };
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

/** Kafelki z8–14 jednej komórki z6 (tylko leżące w niej, bez sąsiednich z wycinka z zapasem). */
export function kafelkiKomorki(geojson, x6, y6) {
  return kafelkiSzlakow(geojson, granice(Z_KOMORKI, x6, y6)).filter(
    ([z, x, y]) => x >> (z - Z_KOMORKI) === x6 && y >> (z - Z_KOMORKI) === y6,
  );
}

async function zbudujKafelki(katalog) {
  const mbtiles = resolve(ROOT, 'build/szlaki-europa.mbtiles');
  const pmtiles = resolve(ROOT, 'build/szlaki-europa.pmtiles');
  rmSync(mbtiles, { force: true });
  const db = new DatabaseSync(mbtiles);
  db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);');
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
    const lista = kafelkiKomorki(gj, x6, y6);
    db.exec('BEGIN');
    for (const [z, x, y, gz] of lista) {
      wstaw.run(z, x, 2 ** z - 1 - y, gz);
      bajty += gz.length;
    }
    db.exec('COMMIT');
    ile += lista.length;
    szlakow += new Set(gj.features.map((f) => f.properties.id)).size;
    const [gw, gs, ge, gn] = granice(Z_KOMORKI, x6, y6);
    [zasieg[0], zasieg[1], zasieg[2], zasieg[3]] = [Math.min(zasieg[0], gw), Math.min(zasieg[1], gs), Math.max(zasieg[2], ge), Math.max(zasieg[3], gn)];
    console.log(`  ${k + 1}/${pliki.length} ${plik}: ${lista.length} kafelków, razem ${(bajty / 1e6).toFixed(0)} MB`);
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
  if (polecenie === 'komorki' && a && b) {
    // zasięg z nagłówka pliku: osmium fileinfo -j <plik> (bbox) – tu podany ręcznie albo domyślny dla Europy
    const bbox = process.env.BBOX ? process.env.BBOX.split(',').map(Number) : [-32, 27, 70, 82];
    console.log(JSON.stringify(komorki(bbox, b), null, 1));
  } else if (polecenie === 'kafelki' && a) {
    if (!existsSync(a)) throw new Error(`Nie ma katalogu ${a}`);
    await zbudujKafelki(a);
  } else {
    console.error('Użycie: node narzedzia/szlaki_europa.mjs komorki <plik.osm.pbf> <katalog-opl> | kafelki <katalog-opl>');
    process.exit(1);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
