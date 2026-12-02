// Szlaki regionu jako kafelki wektorowe: build/<region>-szlaki.geojson → build/<region>-szlaki.pmtiles
//
// Użycie: node narzedzia/szlaki_kafelki.mjs <id-regionu>
//   Potrzebne: pmtiles (go-pmtiles) w PATH albo w zmiennej PMTILES.
//
// Dlaczego: GeoJSON szlaków trzeba wczytać w całości (Sudety 30 MB – w przeglądarce ok. minuty),
// a dla pasm Europy byłyby to setki MB. Kafelki (MVT, warstwa „szlaki”) mapa czyta kawałkami,
// tylko dla widocznego fragmentu. Właściwości jak w GeoJSON (narzedzia/szlaki.mjs): k (kolor),
// i/n (miejsce na wspólnym odcinku), s (nazwa), r (numer), w (sieć), id (relacja OSM).
//
// Zoomy 8–14 (styl pokazuje szlaki od 9); powyżej 14 mapa powiększa kafelki z14.

import { readFileSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import geojsonvt from 'geojson-vt';
import vtpbf from 'vt-pbf';
import { kafelki } from './poziomice.mjs';
import { jedenNaKolor } from './szlaki.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ZOOM_MIN = 8;
export const ZOOM_MAX = 14;
const EXTENT = 4096;

/** Kafelki MVT (gzip) z GeoJSON szlaków: [[z, x, y, bajty], …] tylko niepuste; jedna linia na kolor. */
export function kafelkiSzlakow(geojson, bbox, { zMin = ZOOM_MIN, zMax = ZOOM_MAX } = {}) {
  const indeks = geojsonvt(jedenNaKolor(geojson), { maxZoom: zMax, indexMaxZoom: zMax, tolerance: 2, extent: EXTENT, buffer: 64 });
  const wynik = [];
  for (let z = zMin; z <= zMax; z++) {
    for (const [x, y] of kafelki(bbox, z)) {
      const kafel = indeks.getTile(z, x, y);
      if (!kafel || !kafel.features.length) continue;
      const pbf = vtpbf.fromGeojsonVt({ szlaki: kafel }, { version: 2, extent: EXTENT });
      wynik.push([z, x, y, gzipSync(Buffer.from(pbf), { level: 9 })]);
    }
  }
  return wynik;
}

function main() {
  const id = process.argv[2];
  const region = JSON.parse(readFileSync(resolve(ROOT, 'regiony.json'), 'utf8')).regiony.find((r) => r.id === id);
  if (!region) throw new Error(`Nieznany region: ${id}`);
  const geojson = JSON.parse(readFileSync(resolve(ROOT, `build/${id}-szlaki.geojson`), 'utf8'));

  const mbtiles = resolve(ROOT, `build/${id}-szlaki.mbtiles`);
  const pmtiles = resolve(ROOT, `build/${id}-szlaki.pmtiles`);
  rmSync(mbtiles, { force: true });
  const db = new DatabaseSync(mbtiles);
  db.exec('CREATE TABLE metadata (name TEXT, value TEXT); CREATE TABLE tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB); CREATE UNIQUE INDEX tile_index ON tiles (zoom_level, tile_column, tile_row);');
  const wstaw = db.prepare('INSERT INTO tiles VALUES (?, ?, ?, ?)');
  let bajty = 0;
  const lista = kafelkiSzlakow(geojson, region.bbox);
  for (const [z, x, y, gz] of lista) {
    wstaw.run(z, x, 2 ** z - 1 - y, gz);
    bajty += gz.length;
  }
  const metadane = {
    name: `${id}-szlaki`,
    format: 'pbf',
    type: 'overlay',
    minzoom: String(ZOOM_MIN),
    maxzoom: String(ZOOM_MAX),
    bounds: region.bbox.join(','),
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
  console.log(
    `Szlaki ${id}: ${lista.length} kafelków, ${(bajty / 1e6).toFixed(1)} MB w kafelkach, ` +
      `${(statSync(pmtiles).size / 1e6).toFixed(1)} MB PMTiles (GeoJSON ${(statSync(resolve(ROOT, `build/${id}-szlaki.geojson`)).size / 1e6).toFixed(1)} MB)`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
