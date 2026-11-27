// Katalog paczek (build/katalog.json) czytany przez aplikację MapyChodzone.
//
// Użycie: node narzedzia/katalog.mjs <data-danych-OSM YYYY-MM-DD> [id-regionu ...]
//   Bez listy regionów: wszystkie regiony z regiony.json, które mają gotowe pliki w build/.
//
// Aplikacja pobiera katalog z ostatniego wydania:
//   https://github.com/grekot/mapychodzone-dane/releases/latest/download/katalog.json
// a pliki z tego samego wydania (adres = katalog obok pliku).

import { readFileSync, writeFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = resolve(ROOT, 'build');

/** Kwadraty BRouter 5×5° (np. E20_N45) pokrywające bbox [w, s, e, n]. */
export function plikiRd5(bbox) {
  const [w, s, e, n] = bbox;
  const nazwa = (lon, lat) =>
    `${lon < 0 ? 'W' : 'E'}${Math.abs(lon)}_${lat < 0 ? 'S' : 'N'}${Math.abs(lat)}`;
  const wynik = [];
  for (let lon = Math.floor(w / 5) * 5; lon < e; lon += 5) {
    for (let lat = Math.floor(s / 5) * 5; lat < n; lat += 5) {
      wynik.push(nazwa(lon, lat));
    }
  }
  return wynik;
}

function sha256(plik) {
  return new Promise((ok, blad) => {
    const h = createHash('sha256');
    createReadStream(plik)
      .on('data', (d) => h.update(d))
      .on('end', () => ok(h.digest('hex')))
      .on('error', blad);
  });
}

async function opisPliku(nazwa) {
  const p = resolve(BUILD, nazwa);
  return { plik: nazwa, rozmiar: statSync(p).size, sha256: await sha256(p) };
}

async function main() {
  const [dataOsm, ...wybrane] = process.argv.slice(2);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataOsm || '')) {
    console.error('Użycie: node narzedzia/katalog.mjs <YYYY-MM-DD> [id-regionu ...]');
    process.exit(1);
  }
  const regiony = JSON.parse(readFileSync(resolve(ROOT, 'regiony.json'), 'utf8')).regiony;
  const katalog = {
    wersja: 1,
    wydanie: `dane-${dataOsm}`,
    zbudowano: new Date().toISOString(),
    daneOsm: dataOsm,
    styl: await opisPliku('styl.json'),
    rd5Zrodlo: 'https://brouter.de/brouter/segments4/',
    regiony: [],
  };
  for (const r of regiony) {
    if (wybrane.length && !wybrane.includes(r.id)) continue;
    const pliki = [`${r.id}.pmtiles`, `${r.id}-szlaki.geojson`];
    if (!pliki.every((p) => existsSync(resolve(BUILD, p)))) continue;
    katalog.regiony.push({
      id: r.id,
      nazwa: r.nazwa,
      opis: r.opis,
      bbox: r.bbox,
      mapa: await opisPliku(pliki[0]),
      szlaki: await opisPliku(pliki[1]),
      rd5: plikiRd5(r.bbox),
    });
  }
  writeFileSync(resolve(BUILD, 'katalog.json'), JSON.stringify(katalog, null, 2));
  console.log(`Katalog: ${katalog.regiony.map((r) => r.id).join(', ') || '(pusty)'} → build/katalog.json`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
