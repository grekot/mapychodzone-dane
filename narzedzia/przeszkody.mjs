// Przeszkody terenowe regionu dla trasy na przełaj („na azymut”) → build/<region>-przeszkody.geojson
//
// Użycie: node narzedzia/przeszkody.mjs <id-regionu> <plik-wyjściowy>
//
// Cechy (właściwość „t”):
//   urwisko  natural=cliff (linia)            – nie do przejścia (aplikacja dokłada margines)
//   woda     natural=water (wielokąt)         – nie do przejścia
//   rzeka    waterway=river (linia)           – bród: duży koszt i ostrzeżenie
//   piarg    natural=scree (wielokąt)         – wolniej
//   skala    natural=bare_rock (wielokąt)     – wolniej
//   park     park narodowy: boundary=national_park albo protected_area z protect_class=2
//            (wielokąt, „n” = nazwa) – tylko ostrzeżenie: poza szlakiem zakaz
//
// Współrzędne zaokrąglone do 5 miejsc (ok. 1 m) i uproszczone (Douglas–Peucker, ok. 5 m).

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zapytajOverpass } from './overpass.mjs';
import { uprosc } from './poziomice.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOLERANCJA = 0.00005; // ok. 5 m

export function typPrzeszkody(tagi) {
  if (tagi.natural === 'cliff') return 'urwisko';
  if (tagi.natural === 'water') return 'woda';
  if (tagi.waterway === 'river') return 'rzeka';
  if (tagi.natural === 'scree') return 'piarg';
  if (tagi.natural === 'bare_rock') return 'skala';
  if (tagi.boundary === 'national_park') return 'park';
  if (tagi.boundary === 'protected_area' && tagi.protect_class === '2') return 'park';
  return null;
}

const LINIE = new Set(['urwisko', 'rzeka']);

function linia(geometria) {
  const pkt = geometria.map((p) => [Math.round(p.lon * 1e5) / 1e5, Math.round(p.lat * 1e5) / 1e5]);
  return uprosc(pkt, TOLERANCJA);
}

/** Pierścienie zewnętrzne relacji wielokątowej z kawałków dróg (łączenie końców). */
export function pierscienie(czlony) {
  const kawalki = czlony.filter((c) => c.role !== 'inner' && c.geometry?.length >= 2).map((c) => c.geometry.map((p) => [p.lon, p.lat]));
  const wynik = [];
  const rowne = (a, b) => a[0] === b[0] && a[1] === b[1];
  while (kawalki.length) {
    let r = kawalki.shift();
    let zmiana = true;
    while (!rowne(r[0], r.at(-1)) && zmiana) {
      zmiana = false;
      for (let i = 0; i < kawalki.length; i++) {
        const k = kawalki[i];
        if (rowne(r.at(-1), k[0])) r = r.concat(k.slice(1));
        else if (rowne(r.at(-1), k.at(-1))) r = r.concat(k.slice(0, -1).reverse());
        else continue;
        kawalki.splice(i, 1);
        zmiana = true;
        break;
      }
    }
    if (r.length >= 4 && rowne(r[0], r.at(-1))) wynik.push(r);
  }
  return wynik;
}

export function doGeojson(osm) {
  const cechy = [];
  for (const e of osm.elements) {
    const t = typPrzeszkody(e.tags || {});
    if (!t) continue;
    const wlasciwosci = t === 'park' ? { t, n: e.tags.name || 'park narodowy' } : { t };
    if (e.type === 'way' && e.geometry?.length >= 2) {
      const l = linia(e.geometry);
      if (LINIE.has(t)) {
        if (l.length >= 2) cechy.push({ type: 'Feature', properties: wlasciwosci, geometry: { type: 'LineString', coordinates: l } });
      } else if (l.length >= 4) {
        cechy.push({ type: 'Feature', properties: wlasciwosci, geometry: { type: 'Polygon', coordinates: [l] } });
      }
    } else if (e.type === 'relation' && e.members) {
      for (const p of pierscienie(e.members)) {
        const l = linia(p.map(([lon, lat]) => ({ lon, lat })));
        if (l.length >= 4) cechy.push({ type: 'Feature', properties: wlasciwosci, geometry: { type: 'Polygon', coordinates: [l] } });
      }
    }
  }
  return { type: 'FeatureCollection', features: cechy };
}

async function main() {
  const [id, wyjscie] = process.argv.slice(2);
  const region = JSON.parse(readFileSync(resolve(ROOT, 'regiony.json'), 'utf8')).regiony.find((r) => r.id === id);
  if (!region || !wyjscie) throw new Error('Użycie: node narzedzia/przeszkody.mjs <id-regionu> <plik-wyjściowy>');
  const [w, s, e, n] = region.bbox;
  const b = `(${s},${w},${n},${e})`;
  const q = `[out:json][timeout:300];(
    way["natural"="cliff"]${b};
    way["natural"~"^(water|scree|bare_rock)$"]${b};
    relation["natural"~"^(water|scree|bare_rock)$"]${b};
    way["waterway"="river"]${b};
    relation["boundary"="national_park"]${b};
    relation["boundary"="protected_area"]["protect_class"="2"]${b};
  );out geom;`;
  const gj = doGeojson(await zapytajOverpass(q));
  writeFileSync(wyjscie, JSON.stringify(gj));
  const licz = {};
  for (const f of gj.features) licz[f.properties.t] = (licz[f.properties.t] || 0) + 1;
  console.log(`${id}: ${JSON.stringify(licz)} → ${wyjscie}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
