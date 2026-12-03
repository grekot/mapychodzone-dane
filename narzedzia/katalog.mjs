// Katalog paczek (build/katalog.json) czytany przez aplikację MapyChodzone.
//
// Użycie: node narzedzia/katalog.mjs <data-mapy-bazowej YYYY-MM-DD> [--wydanie dane-YYYY-MM-DD] [id-regionu ...]
//   Bez listy regionów: wszystkie regiony z regiony.json, które mają gotowe pliki w build/.
//   --wydanie: tag wydania w GitHub Releases (domyślnie dane-<data>).
//
// Aplikacja pobiera katalog z ostatniego wydania:
//   https://github.com/grekot/mapychodzone-dane/releases/latest/download/katalog.json
// a pliki z wydania podanego w polu „wydanie”.
//
// Format paczek (pole „format”):
//   1 – mapa, szlaki, styl (aplikacja 0.0.1),
//   2 – do tego punkty (szczyty z rangą, schroniska, przełęcze…) i znacznik {PUNKTY} w stylu,
//   3 – do tego poziomice (<region>-poziomice.pmtiles, narzedzia/poziomice.mjs), model terenu do
//       cieniowania (<region>-teren.pmtiles, narzedzia/teren.mjs), znaczniki {POZIOMICE}, {TEREN}
//       i przeszkody do trasy na przełaj (<region>-przeszkody.geojson, narzedzia/przeszkody.mjs).
//
// Mapa tła (pole „tlo”, opcjonalne): build/tlo.pmtiles – mapa bazowa Protomaps dla całej Polski,
// Słowacji i Czech do zoomu TLO.maxZoom, tylko do czytania online; wypełnia miejsca poza regionami.
//   pmtiles extract https://build.protomaps.com/<data>.pmtiles build/tlo.pmtiles \
//     --bbox=12.0,47.7,24.2,54.9 --maxzoom=<TLO.maxZoom>
//
// Szlaki Europy (pole „szlakiEuropa”, opcjonalne): build/szlaki-europa.pmtiles z narzedzia/szlaki_europa.mjs
// (zasięg w build/szlaki-europa.json) – szlaki poza regionami, tylko do czytania online (R2 przez Workera,
// nie GitHub: plik może mieć ponad 2 GB, a tyle wynosi limit pliku wydania).
//
// Punkty Europy (pole „punktyEuropa”, opcjonalne): build/punkty-europa.tsv.gz z narzedzia/punkty_europa.mjs –
// nazwy szczytów, przełęczy i schronisk całej Europy do wyszukiwania; jak szlaki Europy tylko w R2.

import { readFileSync, writeFileSync, existsSync, statSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = resolve(ROOT, 'build');
export const FORMAT = 3;
export const TLO = { bbox: [12.0, 47.7, 24.2, 54.9], maxZoom: 12 };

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
  const argumenty = process.argv.slice(2);
  const dataOsm = argumenty.shift();
  let wydanie = `dane-${dataOsm}`;
  const wybrane = [];
  while (argumenty.length) {
    const a = argumenty.shift();
    if (a === '--wydanie') wydanie = argumenty.shift();
    else wybrane.push(a);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dataOsm || '') || !wydanie) {
    console.error('Użycie: node narzedzia/katalog.mjs <YYYY-MM-DD> [--wydanie tag] [id-regionu ...]');
    process.exit(1);
  }
  const regiony = JSON.parse(readFileSync(resolve(ROOT, 'regiony.json'), 'utf8')).regiony;
  const katalog = {
    wersja: 1,
    format: FORMAT,
    wydanie,
    zbudowano: new Date().toISOString(),
    daneOsm: dataOsm,
    styl: await opisPliku('styl.json'),
    rd5Zrodlo: 'https://brouter.de/brouter/segments4/',
    regiony: [],
  };
  for (const r of regiony) {
    if (wybrane.length && !wybrane.includes(r.id)) continue;
    const pliki = [`${r.id}.pmtiles`, `${r.id}-szlaki.pmtiles`, `${r.id}-punkty.geojson`, `${r.id}-poziomice.pmtiles`, `${r.id}-teren.pmtiles`, `${r.id}-przeszkody.geojson`];
    if (!pliki.every((p) => existsSync(resolve(BUILD, p)))) {
      console.warn(`Pomijam ${r.id}: brak któregoś z plików ${pliki.join(', ')}`);
      continue;
    }
    katalog.regiony.push({
      id: r.id,
      nazwa: r.nazwa,
      opis: r.opis,
      grupa: r.grupa ?? 'Polska',
      bbox: r.bbox,
      mapa: await opisPliku(pliki[0]),
      szlaki: await opisPliku(pliki[1]),
      punkty: await opisPliku(pliki[2]),
      poziomice: await opisPliku(pliki[3]),
      teren: await opisPliku(pliki[4]),
      przeszkody: await opisPliku(pliki[5]),
      rd5: plikiRd5(r.bbox),
    });
  }
  if (existsSync(resolve(BUILD, 'tlo.pmtiles'))) {
    katalog.tlo = { ...(await opisPliku('tlo.pmtiles')), bbox: TLO.bbox, maxZoom: TLO.maxZoom };
  }
  if (existsSync(resolve(BUILD, 'szlaki-europa.pmtiles'))) {
    const { bbox } = JSON.parse(readFileSync(resolve(BUILD, 'szlaki-europa.json'), 'utf8'));
    katalog.szlakiEuropa = { ...(await opisPliku('szlaki-europa.pmtiles')), bbox };
  }
  if (existsSync(resolve(BUILD, 'punkty-europa.tsv.gz'))) {
    katalog.punktyEuropa = await opisPliku('punkty-europa.tsv.gz');
  }
  writeFileSync(resolve(BUILD, 'katalog.json'), JSON.stringify(katalog, null, 2));
  console.log(`Katalog (${wydanie}): ${katalog.regiony.map((r) => r.id).join(', ') || '(pusty)'} → build/katalog.json`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
