// Styl mapy MapyChodzone (MapLibre style JSON) → build/styl.json
//
// Użycie: node narzedzia/styl.mjs [plik-wyjściowy]
//
// Podstawa: styl „light” z @protomaps/basemaps (schemat kafelków Protomaps v4, nazwy po polsku),
// do tego:
//   - ścieżki i drogi leśne wyraźniejsze (brązowe), od zoomu 12,
//   - szczyty z wysokością,
//   - warstwa szlaków z pliku GeoJSON (narzedzia/szlaki.mjs) w kolorach PTTK, z przesunięciem,
//     gdy kilka szlaków idzie tym samym odcinkiem.
//
// Aplikacja podmienia znaczniki na ścieżki plików na telefonie:
//   {PACZKA}  plik .pmtiles regionu (źródło „protomaps”, adres pmtiles://{PACZKA})
//   {SZLAKI}  plik GeoJSON szlaków regionu
//   {GLIFY}   katalog z fontami (…/{fontstack}/{range}.pbf)
//   {SPRITE}  katalog ze sprite'ami (light.json/png, light@2x.json/png)

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { layers, namedFlavor } from '@protomaps/basemaps';

export const KOLORY_SZLAKOW = {
  red: '#e3000f',
  blue: '#0057b8',
  green: '#00963c',
  yellow: '#f5c400',
  black: '#1a1a1a',
  white: '#ffffff',
  orange: '#ff8200',
  purple: '#8b3fbf',
  brown: '#8b5a2b',
  gray: '#7a7a7a',
};

const OSM = '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>';

function kolorSzlaku() {
  const m = ['match', ['get', 'k']];
  for (const [k, v] of Object.entries(KOLORY_SZLAKOW)) m.push(k, v);
  m.push(KOLORY_SZLAKOW.gray);
  return m;
}

// Szerokość linii jednego szlaku w zależności od zoomu.
const SZER = [
  [9, 1.0],
  [12, 2.0],
  [14, 3.0],
  [17, 5.0],
];

function szerokosc(dodaj = 0) {
  return ['interpolate', ['linear'], ['zoom'], ...SZER.flatMap(([z, w]) => [z, w + dodaj])];
}

// Przesunięcie: szlaki na wspólnym odcinku leżą obok siebie, symetrycznie wokół osi drogi.
function przesuniecie() {
  const czynnik = ['-', ['get', 'i'], ['/', ['-', ['get', 'n'], 1], 2]];
  return ['interpolate', ['linear'], ['zoom'], ...SZER.flatMap(([z, w]) => [z, ['*', czynnik, w + 0.6]])];
}

export function zbudujStyl() {
  const baza = layers('protomaps', namedFlavor('light'), { lang: 'pl' });

  // Ścieżki: Protomaps rysuje je prawie białe. Na mapie pieszej mają być widoczne.
  const sciezki = baza.find((l) => l.id === 'roads_other');
  if (sciezki) {
    sciezki.minzoom = 12;
    sciezki.paint = {
      'line-color': ['case', ['==', ['get', 'kind_detail'], 'track'], '#a0784e', '#7a5634'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.6, 14, 1.2, 17, 2.5],
      'line-dasharray': [3, 2],
    };
  }

  // Szczyty: osobna warstwa z wysokością, bez szczytów w ogólnej warstwie POI.
  const pois = baza.find((l) => l.id === 'pois');
  if (pois) {
    pois.filter = ['all', pois.filter, ['!=', ['get', 'kind'], 'peak']];
  }
  const szczyty = {
    id: 'szczyty',
    type: 'symbol',
    source: 'protomaps',
    'source-layer': 'pois',
    minzoom: 10,
    filter: ['==', ['get', 'kind'], 'peak'],
    layout: {
      'icon-image': 'peak',
      'icon-size': 0.8,
      'text-font': ['Noto Sans Medium'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 10, 10, 15, 13],
      'text-field': [
        'format',
        ['coalesce', ['get', 'name:pl'], ['get', 'name'], ''],
        {},
        ['case', ['has', 'elevation'], ['concat', '\n', ['to-string', ['round', ['get', 'elevation']]], ' m'], ''],
        { 'font-scale': 0.85 },
      ],
      'text-anchor': 'top',
      'text-offset': [0, 0.6],
      'text-optional': true,
      'symbol-sort-key': ['-', 0, ['coalesce', ['get', 'elevation'], 0]],
    },
    paint: {
      'text-color': '#4a3020',
      'text-halo-color': '#ffffff',
      'text-halo-width': 1.5,
    },
  };

  const szlakiObrys = {
    id: 'szlaki_obrys',
    type: 'line',
    source: 'szlaki',
    minzoom: 9,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': ['match', ['get', 'k'], ['white', 'yellow'], '#555555', '#ffffff'],
      'line-opacity': 0.85,
      'line-width': szerokosc(1.4),
      'line-offset': przesuniecie(),
    },
  };
  const szlaki = {
    id: 'szlaki',
    type: 'line',
    source: 'szlaki',
    minzoom: 9,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': kolorSzlaku(),
      'line-width': szerokosc(),
      'line-offset': przesuniecie(),
    },
  };

  // Szlaki nad drogami, pod wszystkimi napisami.
  const pierwszyNapis = baza.findIndex((l) => l.type === 'symbol');
  const warstwy = [...baza.slice(0, pierwszyNapis), szlakiObrys, szlaki, ...baza.slice(pierwszyNapis)];
  const iPois = warstwy.findIndex((l) => l.id === 'pois');
  warstwy.splice(iPois, 0, szczyty);

  return {
    version: 8,
    name: 'MapyChodzone',
    glyphs: '{GLIFY}/{fontstack}/{range}.pbf',
    sprite: '{SPRITE}/light',
    sources: {
      protomaps: {
        type: 'vector',
        url: 'pmtiles://{PACZKA}',
        attribution: `${OSM} · <a href="https://protomaps.com">Protomaps</a>`,
      },
      szlaki: {
        type: 'geojson',
        data: '{SZLAKI}',
        attribution: OSM,
      },
    },
    layers: warstwy,
  };
}

// Nazwy fontów bez spacji: na telefonie glify leżą w katalogach {GLIFY}/<font>/<zakres>.pbf
// i są czytane przez file://, gdzie spacje w ścieżce wymagałyby kodowania adresu.
export const FONTY = {
  'Noto Sans Regular': 'NotoSans-Regular',
  'Noto Sans Medium': 'NotoSans-Medium',
  'Noto Sans Italic': 'NotoSans-Italic',
};

export function stylJson() {
  let json = JSON.stringify(zbudujStyl());
  for (const [z, na] of Object.entries(FONTY)) json = json.replaceAll(`"${z}"`, `"${na}"`);
  return json;
}

const wyjscie = resolve(process.argv[2] || 'build/styl.json');
mkdirSync(dirname(wyjscie), { recursive: true });
const json = stylJson();
writeFileSync(wyjscie, json);
console.log(`Styl: ${JSON.parse(json).layers.length} warstw → ${wyjscie}`);
