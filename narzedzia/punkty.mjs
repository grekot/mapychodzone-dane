// Punkty turystyczne z OpenStreetMap (Overpass) → GeoJSON dla MapyChodzone:
// szczyty z rangą, przełęcze, schroniska, chatki, wiaty, źródła, punkty i wieże widokowe, parkingi.
//
// Użycie: node narzedzia/punkty.mjs <id-regionu> [plik-wyjściowy]
//   Parkingi tylko przy szlakach: potrzebny build/<id-regionu>-szlaki.geojson (narzedzia/szlaki.mjs).
//   OSM_PAMIEC=<katalog>: odpowiedź Overpass zapisana tam i użyta ponownie (Overpass bywa wolny).
//
// Właściwości:
//   t  typ: szczyt, przelecz, schronisko, chatka, wiata, zrodlo, widok, wieza, parking
//   p  1 = parking płatny (fee=yes)
//   n  nazwa (name:pl, potem name)
//   o  nazwa oryginalna (name), gdy inna niż n – np. „Lysá hora” przy „Łysa Góra”; do wyszukiwania
//   e  wysokość w metrach (jeśli jest)
//   r  ranga 1–4 (1 = najważniejsze), decyduje, od którego zoomu punkt widać:
//      szczyty według izolacji (odległość do najbliższego wyższego szczytu),
//      schroniska 1, chatki i wieże 2, przełęcze 3, reszta 4; parking najbliższy początkowi lub
//      końcowi szlaku (jeden na początek, do 500 m) 3, inny przy szlaku (np. w mieście) 4.
//
// Mapa bazowa (Protomaps) ma szczyty dopiero przy dużym zbliżeniu, dlatego osobna warstwa.
// Dane: © OpenStreetMap contributors, licencja ODbL.

import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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
  // parkingi ogólnodostępne (bez prywatnych, dla klientów sklepu, dla mieszkańców)
  if (tags.amenity === 'parking') {
    if (['private', 'customers', 'no', 'delivery', 'permit', 'residents', 'employees'].includes(tags.access)) return null;
    if (['underground', 'multi-storey', 'rooftop'].includes(tags.parking)) return null;
    return 'parking';
  }
  return null;
}

/** Ile metrów od szlaku może stać parking, żeby był „przy szlaku”. */
export const PARKING_DO_SZLAKU_M = 300;

/** Ile metrów od początku (końca) szlaku może stać parking „na start”. */
export const PARKING_DO_POCZATKU_M = 500;

/**
 * Początki i końce szlaków: w pliku szlaków każdy odcinek ma numer trasy (id), więc końce trasy
 * to wierzchołki, które w jej odcinkach występują raz (przerwy w trasie też, ale to rzadkie).
 * Wynik jako GeoJSON (odcinki zerowej długości); punkty: features[].geometry.coordinates[0].
 */
export function koncowkiSzlakow(szlaki) {
  const trasy = new Map();
  for (const f of szlaki.features || []) {
    const g = f.geometry;
    if (g?.type !== 'LineString' || g.coordinates.length < 2) continue;
    const id = f.properties?.id ?? 'bez-id';
    if (!trasy.has(id)) trasy.set(id, new Map());
    const stopnie = trasy.get(id);
    for (const p of [g.coordinates[0], g.coordinates[g.coordinates.length - 1]]) {
      const k = `${p[0]},${p[1]}`;
      stopnie.set(k, (stopnie.get(k) ?? 0) + 1);
    }
  }
  const features = [];
  for (const stopnie of trasy.values()) {
    for (const [k, n] of stopnie) {
      if (n !== 1) continue;
      const p = k.split(',').map(Number);
      features.push({ geometry: { type: 'LineString', coordinates: [p, p] } });
    }
  }
  return { features };
}

/**
 * Funkcja: czy punkt (lon, lat) leży najdalej [promienM] od linii szlaków (GeoJSON LineString /
 * MultiLineString). Odcinki w siatce ok. 1 km, odległość w płaskim przybliżeniu (wystarcza do 300 m).
 */
export function blisko(szlaki, promienM = PARKING_DO_SZLAKU_M) {
  const OKO = 0.01;
  const siatka = new Map();
  const klucz = (i, j) => `${i}|${j}`;
  for (const f of szlaki.features || []) {
    const g = f.geometry;
    if (!g) continue;
    const linie = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const l of linie) {
      for (let k = 1; k < l.length; k++) {
        const [a, b] = [l[k - 1], l[k]];
        for (let i = Math.floor(Math.min(a[0], b[0]) / OKO); i <= Math.floor(Math.max(a[0], b[0]) / OKO); i++) {
          for (let j = Math.floor(Math.min(a[1], b[1]) / OKO); j <= Math.floor(Math.max(a[1], b[1]) / OKO); j++) {
            const kk = klucz(i, j);
            if (!siatka.has(kk)) siatka.set(kk, []);
            siatka.get(kk).push([a, b]);
          }
        }
      }
    }
  }
  return (lon, lat) => {
    const mx = 111320 * Math.cos((lat * Math.PI) / 180), my = 110540;
    const zasieg = Math.ceil(promienM / 1000);
    const [ci, cj] = [Math.floor(lon / OKO), Math.floor(lat / OKO)];
    for (let i = ci - zasieg; i <= ci + zasieg; i++) {
      for (let j = cj - zasieg; j <= cj + zasieg; j++) {
        for (const [a, b] of siatka.get(klucz(i, j)) || []) {
          const [ax, ay, bx, by] = [(a[0] - lon) * mx, (a[1] - lat) * my, (b[0] - lon) * mx, (b[1] - lat) * my];
          const [dx, dy] = [bx - ax, by - ay];
          const t = dx || dy ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy))) : 0;
          if (Math.hypot(ax + t * dx, ay + t * dy) <= promienM) return true;
        }
      }
    }
    return false;
  };
}

const RANGA_TYPU = { schronisko: 1, chatka: 2, wieza: 2, przelecz: 3, wiata: 4, zrodlo: 4, widok: 4, parking: 4 };

/**
 * [szlaki]: { przy, koncowki } – funkcja (lon, lat) z [blisko] (czy przy szlaku) i lista [lon, lat]
 * początków i końców szlaków; bez nich parkingów nie ma (nie wiadomo, które są przy szlakach).
 */
export function doGeojson(osm, bbox, szlaki = null) {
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
    if (t === 'parking' && !szlaki?.przy(lon, lat)) continue;
    const nazwa = (tags['name:pl'] || tags.name || '').trim();
    // bez nazwy zostają tylko obiekty przydatne w terenie (wiata, źródło, wieża, punkt widokowy)
    if (!nazwa && ['szczyt', 'przelecz', 'schronisko', 'chatka'].includes(t)) continue;
    const klucz = `${t}|${nazwa}|${lat.toFixed(3)}|${lon.toFixed(3)}`;
    if (widziane.has(klucz)) continue;
    widziane.add(klucz);
    const oryginalna = (tags.name || '').trim();
    punkty.push({
      t,
      n: nazwa,
      o: oryginalna && oryginalna !== nazwa ? oryginalna : undefined,
      e: wysokosc(tags.ele),
      p: t === 'parking' && tags.fee === 'yes' ? 1 : undefined,
      lat,
      lon,
    });
  }

  const szczyty = punkty.filter((p) => p.t === 'szczyt');
  const izo = izolacje(szczyty);
  szczyty.forEach((p, i) => (p.r = rangaSzczytu(izo[i])));
  for (const p of punkty) if (p.t !== 'szczyt') p.r = RANGA_TYPU[p.t] ?? 4;
  // przy każdym początku (końcu) szlaku jeden, najbliższy parking widoczny wcześniej (ranga 3);
  // w mieście, gdzie zaczyna się kilka szlaków, nie zasypuje to mapy wszystkimi parkingami
  const parkingi = punkty.filter((p) => p.t === 'parking');
  if (parkingi.length && szlaki?.koncowki) {
    const OKO = 0.01;
    const siatka = new Map();
    for (const p of parkingi) {
      const k = `${Math.floor(p.lon / OKO)}|${Math.floor(p.lat / OKO)}`;
      if (!siatka.has(k)) siatka.set(k, []);
      siatka.get(k).push(p);
    }
    for (const [lon, lat] of szlaki.koncowki) {
      let najblizszy = null, min = PARKING_DO_POCZATKU_M / 1000;
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          for (const p of siatka.get(`${Math.floor(lon / OKO) + i}|${Math.floor(lat / OKO) + j}`) || []) {
            const d = odlegloscKm(lat, lon, p.lat, p.lon);
            if (d <= min) [najblizszy, min] = [p, d];
          }
        }
      }
      if (najblizszy) najblizszy.r = 3;
    }
  }

  const features = punkty.filter(wRegionie).map((p) => {
    const props = { t: p.t, r: p.r };
    if (p.n) props.n = p.n;
    if (p.o) props.o = p.o;
    if (p.e != null) props.e = p.e;
    if (p.p) props.p = p.p;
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
  nwr["amenity"="parking"]${b};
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
  const plikSzlakow = resolve(ROOT, `build/${id}-szlaki.geojson`);
  if (!existsSync(plikSzlakow)) throw new Error(`Brak ${plikSzlakow} (parkingi przy szlakach): najpierw narzedzia/szlaki.mjs`);
  const linie = JSON.parse(readFileSync(plikSzlakow, 'utf8'));
  const szlaki = { przy: blisko(linie), koncowki: koncowkiSzlakow(linie).features.map((f) => f.geometry.coordinates[0]) };
  const pamiec = process.env.OSM_PAMIEC ? resolve(process.env.OSM_PAMIEC, `${id}-punkty-osm.json`) : null;
  let osm;
  if (pamiec && existsSync(pamiec)) {
    osm = JSON.parse(readFileSync(pamiec, 'utf8'));
  } else {
    osm = await zapytajOverpass(zapytanie(region.bbox));
    if (pamiec) {
      mkdirSync(dirname(pamiec), { recursive: true });
      writeFileSync(pamiec, JSON.stringify(osm));
    }
  }
  const gj = doGeojson(osm, region.bbox, szlaki);
  const plik = resolve(wyjscie || `build/${id}-punkty.geojson`);
  mkdirSync(dirname(plik), { recursive: true });
  writeFileSync(plik, JSON.stringify(gj));
  const ile = {};
  for (const f of gj.features) ile[f.properties.t] = (ile[f.properties.t] || 0) + 1;
  const rangi = [1, 2, 3, 4].map((r) => gj.features.filter((f) => f.properties.t === 'szczyt' && f.properties.r === r).length);
  const start = gj.features.filter((f) => f.properties.t === 'parking' && f.properties.r === 3).length;
  console.log(`${id}: ${JSON.stringify(ile)}; parkingi przy początkach szlaków ${start}; szczyty wg rang ${rangi.join('/')} → ${plik}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
