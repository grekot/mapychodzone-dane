// Szlaki piesze z OpenStreetMap (Overpass API) → GeoJSON dla warstwy szlaków MapyChodzone.
//
// Użycie: node narzedzia/szlaki.mjs <id-regionu> [plik-wyjściowy]
//   np.   node narzedzia/szlaki.mjs wyspowy-gorce build/wyspowy-gorce-szlaki.geojson
//
// Jedna cecha (Feature) = jeden odcinek drogi (way) w jednej relacji szlaku. Gdy kilka szlaków
// biegnie tym samym odcinkiem, każdy dostaje własny indeks `i` z `n`, a styl mapy przesuwa
// linie obok siebie (line-offset). Kolejność na odcinku: czerwony, niebieski, zielony,
// żółty, czarny, reszta (jak ważność szlaków PTTK). Do kafelków idzie jedna linia na kolor
// ([jedenNaKolor]): w Alpach jedną ścieżką biegnie nieraz kilka szlaków tego samego koloru.
//
// Właściwości (krótkie klucze, żeby plik był mały):
//   k  kolor szlaku (nazwa: red, blue, green, yellow, black, ...); bez koloru w OSM: gray, a w
//      Słowenii, Chorwacji, Austrii i Włoszech red (tam szlaki znakuje się na czerwono-biało)
//   i  indeks szlaku na odcinku (0..n-1)
//   n  liczba szlaków na odcinku
//   r  numer szlaku (ref), jeśli jest
//   s  nazwa szlaku (name)
//   w  sieć: iwn, nwn, rwn, lwn
//   id identyfikator relacji OSM
//
// Dane: © OpenStreetMap contributors, licencja ODbL.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zapytajOverpass } from './overpass.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const KOLEJNOSC = ['red', 'blue', 'green', 'yellow', 'black'];
const ZNANE = new Set([...KOLEJNOSC, 'white', 'orange', 'purple', 'brown', 'gray']);

/** Kolor z tagów relacji albo null, gdy go nie ma (osmc:symbol, colour). */
function kolorZTagow(tags) {
  const osmc = (tags['osmc:symbol'] || '').trim().toLowerCase();
  if (osmc) {
    const k = osmc.split(':')[0].trim();
    if (ZNANE.has(k)) return k;
    if (k === 'grey') return 'gray';
    if (k === 'violet') return 'purple';
  }
  const c = (tags.colour || tags.color || '').trim().toLowerCase();
  if (ZNANE.has(c)) return c;
  if (c === 'grey') return 'gray';
  if (c === '#ff0000' || c === 'czerwony') return 'red';
  if (c === '#0000ff' || c === 'niebieski') return 'blue';
  if (c === '#00ff00' || c === '#008000' || c === 'zielony') return 'green';
  if (c === '#ffff00' || c === 'żółty') return 'yellow';
  if (c === '#000000' || c === 'czarny') return 'black';
  return null;
}

export function kolorSzlaku(tags) {
  return kolorZTagow(tags) ?? 'gray';
}

// Kraje, w których szlaki znakuje się na czerwono-biało (Słowenia i Chorwacja: Knafelčeva
// markacija, Austria: rot-weiß-rot, Włochy: CAI bianco-rosso). Szlak bez koloru w OSM (np. Alpe
// Adria Trail) jest tam w terenie czerwony, więc rysujemy go na czerwono, a nie cienką szarą linią.
// Granice: Natural Earth 1:10m (domena publiczna), przez world-atlas 2.0.2.
let krajeCzerwone;
function wKrajuCzerwonym([lon, lat]) {
  krajeCzerwone ??= JSON.parse(readFileSync(resolve(ROOT, 'narzedzia', 'kraje-czerwone.geojson'), 'utf8')).features.flatMap(
    (f) => f.geometry.coordinates.map((pierscienie) => {
      let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of pierscienie[0]) [w, s, e, n] = [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)];
      return { ramka: [w, s, e, n], pierscienie };
    }),
  );
  for (const { ramka, pierscienie } of krajeCzerwone) {
    if (lon < ramka[0] || lon > ramka[2] || lat < ramka[1] || lat > ramka[3]) continue;
    let w = false;
    for (const r of pierscienie) {
      for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, yi] = r[i], [xj, yj] = r[j];
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) w = !w;
      }
    }
    if (w) return true;
  }
  return false;
}

function waga(kolor) {
  const i = KOLEJNOSC.indexOf(kolor);
  return i === -1 ? KOLEJNOSC.length : i;
}

const zaokr = (x) => Math.round(x * 1e5) / 1e5;

export function doGeojson(osm) {
  // way id → lista szlaków (relacji) na tym odcinku
  const odcinki = new Map();
  for (const el of osm.elements || []) {
    if (el.type !== 'relation') continue;
    const t = el.tags || {};
    if (t.state === 'proposed' || t.state === 'disused' || t['disused:route']) continue;
    const szlak = {
      id: el.id,
      k: kolorZTagow(t),
      r: t.ref || '',
      s: t.name || '',
      w: t.network || '',
    };
    for (const m of el.members || []) {
      if (m.type !== 'way' || !Array.isArray(m.geometry) || m.geometry.length < 2) continue;
      // Pomijamy role „platform” itp. (przystanki), zostawiamy trasę.
      if (m.role && !['', 'forward', 'backward', 'main', 'alternative', 'excursion', 'approach', 'connection'].includes(m.role)) continue;
      let o = odcinki.get(m.ref);
      if (!o) {
        o = { geom: m.geometry, szlaki: [] };
        odcinki.set(m.ref, o);
      }
      if (!o.szlaki.some((s) => s.id === szlak.id)) o.szlaki.push(szlak);
    }
  }
  const features = [];
  for (const [wayId, o] of odcinki) {
    const coords = o.geom.map((p) => [zaokr(p.lon), zaokr(p.lat)]);
    const srodek = coords[Math.floor(coords.length / 2)];
    const domyslny = o.szlaki.some((s) => !s.k) && wKrajuCzerwonym(srodek) ? 'red' : 'gray';
    const szlaki = o.szlaki.map((s) => ({ ...s, k: s.k ?? domyslny }));
    szlaki.sort((a, b) => waga(a.k) - waga(b.k) || a.id - b.id);
    szlaki.forEach((s, i) => {
      const props = { k: s.k, i, n: szlaki.length, id: s.id };
      if (s.r) props.r = s.r;
      if (s.s) props.s = s.s;
      if (s.w) props.w = s.w;
      features.push({ type: 'Feature', properties: props, geometry: { type: 'LineString', coordinates: coords } });
    });
  }
  return { type: 'FeatureCollection', features, _odcinki: odcinki.size };
}

/**
 * Jedna cecha na kolor na odcinku (nazwy i numery szlaków tego koloru razem), z nowymi i/n.
 * Pod Monte Lussari ścieżką biegną trzy niebieskie szlaki pielgrzymie, czerwony CAI i dwa bez
 * koloru: sześć równoległych linii (w tym trzy niebieskie) zamiast trzech; w terenie i tak widać
 * jeden znak niebieski. Odcinek rozpoznaje po tych samych współrzędnych (cechy z [doGeojson]).
 */
export function jedenNaKolor(geojson) {
  const odcinki = new Map();
  for (const f of geojson.features) {
    const klucz = f.geometry.type + JSON.stringify(f.geometry.coordinates);
    const o = odcinki.get(klucz);
    if (o) o.push(f);
    else odcinki.set(klucz, [f]);
  }
  const features = [];
  for (const o of odcinki.values()) {
    const kolory = [];
    for (const f of o.sort((a, b) => (a.properties.i ?? 0) - (b.properties.i ?? 0))) {
      const p = f.properties;
      const ten = kolory.find((k) => k.properties.k === p.k);
      if (!ten) {
        kolory.push({ ...f, properties: { ...p } });
        continue;
      }
      const q = ten.properties;
      if (p.s && !(q.s ?? '').split(' · ').includes(p.s)) q.s = q.s ? `${q.s} · ${p.s}` : p.s;
      if (p.r && !(q.r ?? '').split(', ').includes(p.r)) q.r = q.r ? `${q.r}, ${p.r}` : p.r;
    }
    kolory.forEach((f, i) => Object.assign(f.properties, { i, n: kolory.length }));
    features.push(...kolory);
  }
  return { ...geojson, features };
}

function pobierz(bbox) {
  const [w, s, e, n] = bbox;
  return zapytajOverpass(`[out:json][timeout:300];relation["route"~"^(hiking|foot)$"](${s},${w},${n},${e});out geom;`);
}

async function main() {
  const [id, wyjscie] = process.argv.slice(2);
  if (!id) {
    console.error('Użycie: node narzedzia/szlaki.mjs <id-regionu> [plik-wyjściowy]');
    process.exit(1);
  }
  const regiony = JSON.parse(readFileSync(resolve(ROOT, 'regiony.json'), 'utf8')).regiony;
  const region = regiony.find((r) => r.id === id);
  if (!region) throw new Error(`Nie ma regionu ${id} w regiony.json`);
  const osm = await pobierz(region.bbox);
  const gj = doGeojson(osm);
  const relacje = new Set(gj.features.map((f) => f.properties.id)).size;
  const odcinki = gj._odcinki;
  delete gj._odcinki;
  const plik = resolve(wyjscie || `build/${id}-szlaki.geojson`);
  mkdirSync(dirname(plik), { recursive: true });
  writeFileSync(plik, JSON.stringify(gj));
  console.log(`${id}: ${relacje} szlaków, ${odcinki} odcinków, ${gj.features.length} cech → ${plik}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
