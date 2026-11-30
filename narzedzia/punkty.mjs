// Punkty turystyczne z OpenStreetMap (Overpass) → GeoJSON dla MapyChodzone:
// szczyty z rangą, przełęcze, schroniska, chatki, wiaty, źródła, punkty i wieże widokowe.
//
// Użycie: node narzedzia/punkty.mjs <id-regionu> [plik-wyjściowy]
//
// Właściwości:
//   t  typ: szczyt, przelecz, schronisko, chatka, wiata, zrodlo, widok, wieza
//   n  nazwa (name:pl, potem name)
//   o  nazwa oryginalna (name), gdy inna niż n – np. „Lysá hora” przy „Łysa Góra”; do wyszukiwania
//   e  wysokość w metrach (jeśli jest)
//   r  ranga 1–4 (1 = najważniejsze), decyduje, od którego zoomu punkt widać:
//      szczyty według izolacji (odległość do najbliższego wyższego szczytu),
//      schroniska 1, chatki i wieże 2, przełęcze 3, reszta 4.
//
// Mapa bazowa (Protomaps) ma szczyty dopiero przy dużym zbliżeniu, dlatego osobna warstwa.
// Dane: © OpenStreetMap contributors, licencja ODbL.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zapytajOverpass } from './overpass.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Zapas wokół regionu przy liczeniu izolacji, żeby szczyt przy krawędzi nie wyszedł za ważny. */
const ZAPAS = 0.15;

/** Progi izolacji (km) dla rang szczytów 1, 2, 3; poniżej – ranga 4. */
export const PROGI_IZOLACJI = [6, 2.5, 1];

export function odlegloscKm(lat1, lon1, lat2, lon2) {
  const r = 6371.0088;
  const rad = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * rad) / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Wysokość z tagu ele ("1310", "1310 m", "1310,5") albo null. */
export function wysokosc(ele) {
  if (ele == null) return null;
  const m = /^\s*(-?\d+(?:[.,]\d+)?)/.exec(String(ele));
  return m ? Math.round(Number(m[1].replace(',', '.'))) : null;
}

/** Izolacja (km) każdego szczytu: odległość do najbliższego wyższego. Najwyższy dostaje Infinity. */
export function izolacje(szczyty) {
  return szczyty.map((p) => {
    if (p.e == null) return 0;
    let min = Infinity;
    for (const q of szczyty) {
      if (q === p || q.e == null || q.e <= p.e) continue;
      const d = odlegloscKm(p.lat, p.lon, q.lat, q.lon);
      if (d < min) min = d;
    }
    return min;
  });
}

export function rangaSzczytu(izolacjaKm) {
  const i = PROGI_IZOLACJI.findIndex((prog) => izolacjaKm >= prog);
  return i === -1 ? 4 : i + 1;
}

export function typPunktu(tags) {
  if (tags.natural === 'peak') return 'szczyt';
  if (tags.natural === 'saddle' || tags.mountain_pass === 'yes') return 'przelecz';
  if (tags.tourism === 'alpine_hut') return 'schronisko';
  if (tags.tourism === 'wilderness_hut') return 'chatka';
  if (tags.amenity === 'shelter') {
    if (['public_transport', 'bicycle_parking'].includes(tags.shelter_type)) return null;
    return 'wiata';
  }
  if (tags.natural === 'spring') return 'zrodlo';
  if (tags.man_made === 'tower' && tags['tower:type'] === 'observation') return 'wieza';
  if (tags.tourism === 'viewpoint') return 'widok';
  return null;
}

const RANGA_TYPU = { schronisko: 1, chatka: 2, wieza: 2, przelecz: 3, wiata: 4, zrodlo: 4, widok: 4 };

export function doGeojson(osm, bbox) {
  const [w, s, e, n] = bbox;
  const wRegionie = (p) => p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n;
  const punkty = [];
  const widziane = new Set();
  for (const el of osm.elements || []) {
    const tags = el.tags || {};
    const t = typPunktu(tags);
    if (!t) continue;
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) continue;
    const nazwa = (tags['name:pl'] || tags.name || '').trim();
    // bez nazwy zostają tylko obiekty przydatne w terenie (wiata, źródło, wieża, punkt widokowy)
    if (!nazwa && ['szczyt', 'przelecz', 'schronisko', 'chatka'].includes(t)) continue;
    const klucz = `${t}|${nazwa}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
    if (widziane.has(klucz)) continue;
    widziane.add(klucz);
    const oryginalna = (tags.name || '').trim();
    punkty.push({ t, n: nazwa, o: oryginalna && oryginalna !== nazwa ? oryginalna : undefined, e: wysokosc(tags.ele), lat, lon });
  }

  const szczyty = punkty.filter((p) => p.t === 'szczyt');
  const izo = izolacje(szczyty);
  szczyty.forEach((p, i) => (p.r = rangaSzczytu(izo[i])));
  for (const p of punkty) if (p.t !== 'szczyt') p.r = RANGA_TYPU[p.t] ?? 4;

  const features = punkty.filter(wRegionie).map((p) => {
    const props = { t: p.t, r: p.r };
    if (p.n) props.n = p.n;
    if (p.o) props.o = p.o;
    if (p.e != null) props.e = p.e;
    return {
      type: 'Feature',
      properties: props,
      geometry: { type: 'Point', coordinates: [Math.round(p.lon * 1e5) / 1e5, Math.round(p.lat * 1e5) / 1e5] },
    };
  });
  // ważniejsze i wyższe najpierw: MapLibre przy kolizji napisów zostawia wcześniejsze
  features.sort((a, b) => a.properties.r - b.properties.r || (b.properties.e ?? 0) - (a.properties.e ?? 0));
  return { type: 'FeatureCollection', features };
}

function zapytanie(bbox) {
  const [w, s, e, n] = bbox;
  const z = `(${s - ZAPAS},${w - ZAPAS},${n + ZAPAS},${e + ZAPAS})`;
  const b = `(${s},${w},${n},${e})`;
  return `[out:json][timeout:300];
(
  node["natural"="peak"]${z};
  node["natural"="saddle"]${b};
  node["mountain_pass"="yes"]${b};
  nwr["tourism"="alpine_hut"]${b};
  nwr["tourism"="wilderness_hut"]${b};
  nwr["amenity"="shelter"]${b};
  node["natural"="spring"]${b};
  nwr["man_made"="tower"]["tower:type"="observation"]${b};
  node["tourism"="viewpoint"]${b};
);
out center tags;`;
}

async function main() {
  const [id, wyjscie] = process.argv.slice(2);
  if (!id) {
    console.error('Użycie: node narzedzia/punkty.mjs <id-regionu> [plik-wyjściowy]');
    process.exit(1);
  }
  const regiony = JSON.parse(readFileSync(resolve(ROOT, 'regiony.json'), 'utf8')).regiony;
  const region = regiony.find((r) => r.id === id);
  if (!region) throw new Error(`Nie ma regionu ${id} w regiony.json`);
  const osm = await zapytajOverpass(zapytanie(region.bbox));
  const gj = doGeojson(osm, region.bbox);
  const plik = resolve(wyjscie || `build/${id}-punkty.geojson`);
  mkdirSync(dirname(plik), { recursive: true });
  writeFileSync(plik, JSON.stringify(gj));
  const ile = {};
  for (const f of gj.features) ile[f.properties.t] = (ile[f.properties.t] || 0) + 1;
  const rangi = [1, 2, 3, 4].map((r) => gj.features.filter((f) => f.properties.t === 'szczyt' && f.properties.r === r).length);
  console.log(`${id}: ${JSON.stringify(ile)}; szczyty wg rang ${rangi.join('/')} → ${plik}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
