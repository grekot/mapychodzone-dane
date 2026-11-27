// Model terenu regionu do cieniowania rzeźby (hillshade) → build/<region>-teren.pmtiles
//
// Użycie: node narzedzia/teren.mjs <id-regionu> [--dem <katalog-na-pliki-DEM>]
//   Potrzebne: pmtiles (go-pmtiles) w PATH albo w zmiennej PMTILES.
//
// Kafelki wysokości 256×256 w kodowaniu „terrarium” (PNG: wysokość = R·256 + G + B/256 − 32768),
// zoom 8–12 (na z12 piksel ma ok. 25 m, tyle co DEM Copernicus GLO-30). MapLibre rysuje z nich
// cienie (warstwa „hillshade”, źródło „raster-dem”) i powiększa je na wyższych zoomach.
// Wysokość zaokrąglona do 0,25 m: lepsza kompresja, bez schodków w cieniowaniu.

import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { Dem, kafelki, xNaLon, yNaLat } from './poziomice.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROZMIAR = 256;
export const ZOOMY_TERENU = [8, 9, 10, 11, 12];

/** Wysokość → [R, G, B] w kodowaniu terrarium, z krokiem 0,25 m. */
export function terrarium(wysokosc) {
  const v = Math.round((wysokosc + 32768) * 4) / 4;
  const r = Math.floor(v / 256);
  const g = Math.floor(v) % 256;
  const b = Math.round((v - Math.floor(v)) * 256);
  return [r, g, b];
}

export function zTerrarium(r, g, b) {
  return r * 256 + g + b / 256 - 32768;
}

/** Najprostszy koder PNG (RGB 8 bit); filtr wybierany dla każdego wiersza (Sub / Up / Paeth). */
export function png(rgb, w, h) {
  const wiersz = w * 3;
  const surowe = Buffer.alloc((wiersz + 1) * h);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  const kandydat = Buffer.alloc(wiersz);
  for (let y = 0; y < h; y++) {
    let najlepszy = 0, suma = Infinity;
    const wynik = Buffer.alloc(wiersz);
    for (const filtr of [1, 2, 4]) {
      let s = 0;
      for (let i = 0; i < wiersz; i++) {
        const x = rgb[y * wiersz + i];
        const a = i >= 3 ? rgb[y * wiersz + i - 3] : 0;
        const b = y > 0 ? rgb[(y - 1) * wiersz + i] : 0;
        const c = i >= 3 && y > 0 ? rgb[(y - 1) * wiersz + i - 3] : 0;
        const pred = filtr === 1 ? a : filtr === 2 ? b : paeth(a, b, c);
        const d = (x - pred) & 0xff;
        kandydat[i] = d;
        s += d < 128 ? d : 256 - d;
      }
      if (s < suma) { suma = s; najlepszy = filtr; kandydat.copy(wynik); }
    }
    surowe[y * (wiersz + 1)] = najlepszy;
    wynik.copy(surowe, y * (wiersz + 1) + 1);
  }
  const kawalek = (typ, dane) => {
    const dl = Buffer.alloc(4);
    dl.writeUInt32BE(dane.length);
    const td = Buffer.concat([Buffer.from(typ, 'ascii'), dane]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([dl, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bity na kanał
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    kawalek('IHDR', ihdr),
    kawalek('IDAT', deflateSync(surowe, { level: 9 })),
    kawalek('IEND', Buffer.alloc(0)),
  ]);
}

async function main() {
  const argumenty = process.argv.slice(2);
  const id = argumenty.shift();
  let katalogDem = resolve(ROOT, 'build/dem');
  while (argumenty.length) {
    const a = argumenty.shift();
    if (a === '--dem') katalogDem = resolve(argumenty.shift());
  }
  const region = JSON.parse(readFileSync(resolve(ROOT, 'regiony.json'), 'utf8')).regiony.find((r) => r.id === id);
  if (!region) throw new Error(`Nieznany region: ${id}`);
  mkdirSync(katalogDem, { recursive: true });

  const [w, s, e, n] = region.bbox;
  const dem = new Dem();
  // na małych zoomach kafelek wystaje poza bbox nawet o kilkadziesiąt km: DEM z zapasem 1°
  for (let lat = Math.floor(s - 1); lat <= Math.floor(n + 1); lat++) {
    for (let lon = Math.floor(w - 1); lon <= Math.floor(e + 1); lon++) await dem.wczytaj(katalogDem, lat, lon);
  }

  const mbtiles = resolve(ROOT, `build/${id}-teren.mbtiles`);
  const pmtiles = resolve(ROOT, `build/${id}-teren.pmtiles`);
  rmSync(mbtiles, { force: true });
  const db = new DatabaseSync(mbtiles);
  db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);');
  const wstaw = db.prepare('INSERT INTO tiles VALUES (?, ?, ?, ?)');
  const rgb = new Uint8Array(ROZMIAR * ROZMIAR * 3);
  let bajty = 0, licznik = 0;

  for (const z of ZOOMY_TERENU) {
    const lista = kafelki(region.bbox, z);
    // poniżej z12 piksel obejmuje kilka pikseli DEM: średnia z próbek 2×2 albo 4×4
    const probki = Math.min(4, 2 ** (12 - z));
    for (const [x, y] of lista) {
      for (let j = 0; j < ROZMIAR; j++) {
        for (let i = 0; i < ROZMIAR; i++) {
          let suma = 0, ile = 0;
          for (let pj = 0; pj < probki; pj++) {
            const lat = yNaLat(y + (j + (pj + 0.5) / probki) / ROZMIAR, z);
            for (let pi = 0; pi < probki; pi++) {
              const h = dem.wysokosc(xNaLon(x + (i + (pi + 0.5) / probki) / ROZMIAR, z), lat);
              if (Number.isFinite(h)) { suma += h; ile++; }
            }
          }
          const [r, g, b] = terrarium(ile ? suma / ile : 0);
          const k = (j * ROZMIAR + i) * 3;
          rgb[k] = r; rgb[k + 1] = g; rgb[k + 2] = b;
        }
      }
      const dane = png(rgb, ROZMIAR, ROZMIAR);
      wstaw.run(z, x, 2 ** z - 1 - y, dane);
      bajty += dane.length;
      if (++licznik % 100 === 0) console.log(`    ${licznik} kafelków, ${(bajty / 1e6).toFixed(1)} MB`);
    }
    console.log(`  z${z}: ${lista.length} kafelków`);
  }

  const metadane = {
    name: `${id}-teren`,
    format: 'png',
    type: 'baselayer',
    minzoom: String(ZOOMY_TERENU[0]),
    maxzoom: String(ZOOMY_TERENU.at(-1)),
    bounds: region.bbox.join(','),
    encoding: 'terrarium',
    attribution: 'Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA',
  };
  const meta = db.prepare('INSERT INTO metadata VALUES (?, ?)');
  for (const [k, v] of Object.entries(metadane)) meta.run(k, v);
  db.close();

  rmSync(pmtiles, { force: true });
  execFileSync(process.env.PMTILES || 'pmtiles', ['convert', mbtiles, pmtiles], { stdio: 'inherit' });
  rmSync(mbtiles, { force: true });
  console.log(`Teren ${id}: ${licznik} kafelków, ${(statSync(pmtiles).size / 1e6).toFixed(1)} MB → ${pmtiles}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
