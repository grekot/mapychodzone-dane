// Poziomice regionu z DEM Copernicus GLO-30 → build/<region>-poziomice.pmtiles
//
// Użycie: node narzedzia/poziomice.mjs <id-regionu> [--dem <katalog-na-pliki-DEM>]
//   Potrzebne: pmtiles (go-pmtiles) w PATH albo w zmiennej PMTILES.
//
// Kroki:
//   1. Kafelki DEM 1°×1° (Copernicus GLO-30, publiczny bucket AWS, ok. 25–45 MB każdy) do katalogu
//      podręcznego (domyślnie build/dem); pobierane raz.
//   2. Dla każdego kafelka mapy na zoomie 11 i 12: siatka 512×512 (+ zakładka) wysokości z DEM
//      (interpolacja dwuliniowa, lekkie wygładzenie), izolinie d3-contour co 50 m (z11) albo 10 m (z12).
//   3. Kafelki wektorowe (MVT, warstwa „poziomice”, atrybut „ele”) do MBTiles, potem `pmtiles convert`.
//
// Na zoomach 13+ MapLibre powiększa kafelki z12 (dokładność ok. 1,5 m na kafelek 4096).
// Styl: z11 co 50 m, z12 co 20 m, od z13 co 10 m; etykiety na co 50 m / 100 m.
//
// Uwaga: GLO-30 to model powierzchni (DSM), w lasach zawiera część wysokości drzew; wygładzenie
// łagodzi szum, ale poziomice w lasach mogą być przesunięte o kilka–kilkanaście metrów wysokości.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { fromFile } from 'geotiff';
import { contours } from 'd3-contour';
import vtpbf from 'vt-pbf';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const EXTENT = 4096;
const SIATKA = 512;
const ZAKLADKA = 8;
export const ZOOMY = { 11: 50, 12: 10 };

/** Nazwa kafelka Copernicus GLO-30 dla narożnika SW (np. N49_00_E020_00). */
export function nazwaDem(lat, lon) {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  const a = String(Math.abs(lat)).padStart(2, '0');
  const o = String(Math.abs(lon)).padStart(3, '0');
  return `Copernicus_DSM_COG_10_${ns}${a}_00_${ew}${o}_00_DEM`;
}

export function adresDem(nazwa) {
  return `https://copernicus-dem-30m.s3.amazonaws.com/${nazwa}/${nazwa}.tif`;
}

/** Kafelki mapy (x, y) na zoomie z pokrywające bbox [w, s, e, n]. */
export function kafelki(bbox, z) {
  const [w, s, e, n] = bbox;
  const x0 = lonNaX(w, z), x1 = lonNaX(e, z);
  const y0 = latNaY(n, z), y1 = latNaY(s, z);
  const wynik = [];
  for (let x = Math.floor(x0); x <= Math.floor(x1 - 1e-9); x++) {
    for (let y = Math.floor(y0); y <= Math.floor(y1 - 1e-9); y++) wynik.push([x, y]);
  }
  return wynik;
}

export const lonNaX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
export const latNaY = (lat, z) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
};
export const xNaLon = (x, z) => (x / 2 ** z) * 360 - 180;
export const yNaLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;

/** Douglas–Peucker dla linii [[x, y], …]. */
export function uprosc(punkty, tolerancja) {
  if (punkty.length < 3) return punkty;
  const t2 = tolerancja * tolerancja;
  const zostaw = new Uint8Array(punkty.length);
  zostaw[0] = zostaw[punkty.length - 1] = 1;
  const stos = [[0, punkty.length - 1]];
  while (stos.length) {
    const [a, b] = stos.pop();
    const [ax, ay] = punkty[a], [bx, by] = punkty[b];
    const dx = bx - ax, dy = by - ay;
    const dl2 = dx * dx + dy * dy;
    let max = -1, gdzie = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = punkty[i];
      let d2;
      if (dl2 === 0) d2 = (px - ax) ** 2 + (py - ay) ** 2;
      else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / dl2));
        d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      }
      if (d2 > max) { max = d2; gdzie = i; }
    }
    if (max > t2) {
      zostaw[gdzie] = 1;
      stos.push([a, gdzie], [gdzie, b]);
    }
  }
  return punkty.filter((_, i) => zostaw[i]);
}

/** Wygładzenie [1 2 1]/4 w obu kierunkach (w miejscu). */
function wygladz(v, n) {
  const t = new Float32Array(v.length);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const l = x > 0 ? v[i - 1] : v[i], p = x < n - 1 ? v[i + 1] : v[i];
      t[i] = (l + 2 * v[i] + p) / 4;
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = y * n + x;
      const g = y > 0 ? t[i - n] : t[i], d = y < n - 1 ? t[i + n] : t[i];
      v[i] = (g + 2 * t[i] + d) / 4;
    }
  }
}

/**
 * Izolinie z siatki n×n (wartości w punktach środków pikseli) jako linie w układzie kafelka:
 * piksel i (z zakładką [zakladka]) ma środek w (i - zakladka + 0.5) / (n - 2·zakladka) · EXTENT.
 * d3-contour zamyka pierścienie wzdłuż brzegu siatki; te kawałki odcinamy.
 */
export function izolinie(wartosci, n, zakladka, odstep, tolerancja = 3) {
  let min = Infinity, max = -Infinity;
  for (const v of wartosci) { if (v < min) min = v; if (v > max) max = v; }
  const wynik = [];
  if (!Number.isFinite(min)) return wynik;
  const skala = EXTENT / (n - 2 * zakladka);
  const gen = contours().size([n, n]).smooth(true);
  for (let prog = Math.ceil(min / odstep) * odstep; prog <= max; prog += odstep) {
    const wielokat = gen.contour(wartosci, prog);
    for (const poligon of wielokat.coordinates) {
      for (const pierscien of poligon) {
        let linia = [];
        const zamknij = () => {
          if (linia.length >= 2) wynik.push({ ele: prog, punkty: uprosc(linia, tolerancja) });
          linia = [];
        };
        for (const [x, y] of pierscien) {
          // d3-contour: (0,0) to lewy górny róg piksela 0, więc środek piksela i to i + 0.5
          if (x <= 0.5 || y <= 0.5 || x >= n - 0.5 || y >= n - 0.5) { zamknij(); continue; }
          linia.push([Math.round((x - zakladka) * skala), Math.round((y - zakladka) * skala)]);
        }
        zamknij();
      }
    }
  }
  return wynik;
}

export class Dem {
  constructor() { this.kafle = new Map(); }

  async wczytaj(katalog, lat, lon) {
    const nazwa = nazwaDem(lat, lon);
    const plik = resolve(katalog, `${nazwa}.tif`);
    if (!existsSync(plik)) {
      console.log(`  DEM ${nazwa}: pobieranie…`);
      const odp = await fetch(adresDem(nazwa));
      if (odp.status === 404 || odp.status === 403) { console.log('    brak (morze?)'); return; }
      if (!odp.ok) throw new Error(`DEM ${nazwa}: HTTP ${odp.status}`);
      writeFileSync(plik + '.part', Buffer.from(await odp.arrayBuffer()));
      renameSync(plik + '.part', plik);
    }
    const tiff = await fromFile(plik);
    const obraz = await tiff.getImage();
    const [dane] = await obraz.readRasters();
    const [ox, oy] = obraz.getOrigin();
    const [rx, ry] = obraz.getResolution();
    this.kafle.set(`${lat},${lon}`, { dane, w: obraz.getWidth(), h: obraz.getHeight(), ox, oy, rx, ry });
  }

  /** Wysokość (m) w punkcie, interpolacja dwuliniowa po środkach pikseli; NaN poza danymi. */
  wysokosc(lon, lat) {
    const k = this.kafle.get(`${Math.floor(lat)},${Math.floor(lon)}`);
    if (!k) return NaN;
    const fx = (lon - k.ox) / k.rx - 0.5;
    const fy = (lat - k.oy) / k.ry - 0.5;
    const x0 = Math.max(0, Math.min(k.w - 2, Math.floor(fx)));
    const y0 = Math.max(0, Math.min(k.h - 2, Math.floor(fy)));
    const tx = Math.max(0, Math.min(1, fx - x0)), ty = Math.max(0, Math.min(1, fy - y0));
    const i = y0 * k.w + x0;
    const a = k.dane[i], b = k.dane[i + 1], c = k.dane[i + k.w], d = k.dane[i + k.w + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  }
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

  // DEM z zapasem 0,1° na zakładki kafelków na brzegach
  const [w, s, e, n] = region.bbox;
  const dem = new Dem();
  for (let lat = Math.floor(s - 0.1); lat <= Math.floor(n + 0.1); lat++) {
    for (let lon = Math.floor(w - 0.1); lon <= Math.floor(e + 0.1); lon++) await dem.wczytaj(katalogDem, lat, lon);
  }

  const mbtiles = resolve(ROOT, `build/${id}-poziomice.mbtiles`);
  const pmtiles = resolve(ROOT, `build/${id}-poziomice.pmtiles`);
  rmSync(mbtiles, { force: true });
  const db = new DatabaseSync(mbtiles);
  db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB);');
  const wstaw = db.prepare('INSERT INTO tiles VALUES (?, ?, ?, ?)');
  const n2 = SIATKA + 2 * ZAKLADKA;
  const wartosci = new Float32Array(n2 * n2);
  let bajty = 0, licznik = 0;

  for (const [zs, odstep] of Object.entries(ZOOMY)) {
    const z = Number(zs);
    const lista = kafelki(region.bbox, z);
    console.log(`  z${z}: ${lista.length} kafelków, co ${odstep} m`);
    for (const [x, y] of lista) {
      for (let j = 0; j < n2; j++) {
        const lat = yNaLat(y + (j - ZAKLADKA + 0.5) / SIATKA, z);
        for (let i = 0; i < n2; i++) {
          const lon = xNaLon(x + (i - ZAKLADKA + 0.5) / SIATKA, z);
          const h = dem.wysokosc(lon, lat);
          wartosci[j * n2 + i] = Number.isFinite(h) ? h : -100;
        }
      }
      wygladz(wartosci, n2);
      const linie = izolinie(wartosci, n2, ZAKLADKA, odstep);
      if (!linie.length) continue;
      const kafel = {
        features: linie.map((l) => ({ geometry: [l.punkty], type: 2, tags: { ele: l.ele } })),
      };
      const pbf = vtpbf.fromGeojsonVt({ poziomice: kafel }, { version: 2, extent: EXTENT });
      const gz = gzipSync(Buffer.from(pbf), { level: 9 });
      wstaw.run(z, x, 2 ** z - 1 - y, gz);
      bajty += gz.length;
      if (++licznik % 100 === 0) console.log(`    ${licznik} kafelków, ${(bajty / 1e6).toFixed(1)} MB`);
    }
  }

  const metadane = {
    name: `${id}-poziomice`,
    format: 'pbf',
    type: 'overlay',
    minzoom: String(Math.min(...Object.keys(ZOOMY).map(Number))),
    maxzoom: String(Math.max(...Object.keys(ZOOMY).map(Number))),
    bounds: region.bbox.join(','),
    attribution: 'Copernicus DEM GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA',
    json: JSON.stringify({ vector_layers: [{ id: 'poziomice', fields: { ele: 'Number' }, minzoom: 11, maxzoom: 12 }] }),
  };
  const meta = db.prepare('INSERT INTO metadata VALUES (?, ?)');
  for (const [k, v] of Object.entries(metadane)) meta.run(k, v);
  db.close();

  rmSync(pmtiles, { force: true });
  execFileSync(process.env.PMTILES || 'pmtiles', ['convert', mbtiles, pmtiles], { stdio: 'inherit' });
  rmSync(mbtiles, { force: true });
  console.log(`Poziomice ${id}: ${licznik} kafelków, ${(statSync(pmtiles).size / 1e6).toFixed(1)} MB → ${pmtiles}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
