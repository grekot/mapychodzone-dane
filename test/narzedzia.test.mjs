import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { kolorSzlaku, doGeojson } from '../narzedzia/szlaki.mjs';
import { plikiRd5 } from '../narzedzia/katalog.mjs';

test('kolor szlaku z osmc:symbol, potem z colour', () => {
  assert.equal(kolorSzlaku({ 'osmc:symbol': 'red:white:red_bar' }), 'red');
  assert.equal(kolorSzlaku({ 'osmc:symbol': 'Yellow:white:yellow_bar' }), 'yellow');
  assert.equal(kolorSzlaku({ 'osmc:symbol': 'grey:white:grey_bar' }), 'gray');
  assert.equal(kolorSzlaku({ colour: 'blue' }), 'blue');
  assert.equal(kolorSzlaku({ colour: '#FF0000' }), 'red');
  assert.equal(kolorSzlaku({}), 'gray');
});

test('szlaki na wspólnym odcinku dostają indeksy w kolejności PTTK', () => {
  const geom = [
    { lat: 49.5, lon: 20.1 },
    { lat: 49.51, lon: 20.11 },
  ];
  const osm = {
    elements: [
      { type: 'relation', id: 2, tags: { 'osmc:symbol': 'yellow:white:yellow_bar' }, members: [{ type: 'way', ref: 10, role: '', geometry: geom }] },
      { type: 'relation', id: 1, tags: { 'osmc:symbol': 'red:white:red_bar', ref: 'GSB' }, members: [{ type: 'way', ref: 10, role: '', geometry: geom }, { type: 'way', ref: 11, role: '', geometry: geom }] },
      { type: 'relation', id: 3, tags: { 'osmc:symbol': 'blue:white:blue_bar', state: 'proposed' }, members: [{ type: 'way', ref: 10, role: '', geometry: geom }] },
      { type: 'relation', id: 4, tags: { colour: 'green' }, members: [{ type: 'way', ref: 12, role: 'platform', geometry: geom }] },
    ],
  };
  const gj = doGeojson(osm);
  const na10 = gj.features.filter((f) => f.properties.n === 2);
  assert.deepEqual(na10.map((f) => [f.properties.k, f.properties.i]), [['red', 0], ['yellow', 1]]);
  assert.equal(gj.features.length, 3); // 2 na odcinku 10 + 1 na 11; proponowany i peron pominięte
  assert.equal(gj.features.find((f) => f.properties.n === 1).properties.r, 'GSB');
});

test('pliki BRouter dla regionów górskich', () => {
  const regiony = JSON.parse(readFileSync(new URL('../regiony.json', import.meta.url), 'utf8')).regiony;
  const rd5 = Object.fromEntries(regiony.map((r) => [r.id, plikiRd5(r.bbox)]));
  assert.deepEqual(rd5['wyspowy-gorce'], ['E15_N45', 'E20_N45']);
  assert.deepEqual(rd5['sudety'], ['E15_N50']);
  assert.deepEqual(rd5['bieszczady'], ['E20_N45']);
  assert.deepEqual(rd5['swietokrzyskie'], ['E20_N50']);
  const wszystkie = new Set(Object.values(rd5).flat());
  assert.deepEqual([...wszystkie].sort(), ['E10_N45', 'E10_N50', 'E15_N45', 'E15_N50', 'E20_N45', 'E20_N50']);
});

import { doGeojson as punktyGeojson, rangaSzczytu, wysokosc, typPunktu } from '../narzedzia/punkty.mjs';

test('punkty: rangi szczytów z izolacji, typy i wysokości', () => {
  assert.equal(rangaSzczytu(Infinity), 1);
  assert.equal(rangaSzczytu(3), 2);
  assert.equal(rangaSzczytu(1.2), 3);
  assert.equal(rangaSzczytu(0.3), 4);
  assert.equal(wysokosc('1310 m'), 1310);
  assert.equal(wysokosc('1022,5'), 1023);
  assert.equal(wysokosc(undefined), null);
  assert.equal(typPunktu({ amenity: 'shelter', shelter_type: 'public_transport' }), null);
  assert.equal(typPunktu({ tourism: 'alpine_hut' }), 'schronisko');

  const osm = {
    elements: [
      { type: 'node', lat: 49.54, lon: 20.11, tags: { natural: 'peak', name: 'Turbacz', ele: '1310' } },
      { type: 'node', lat: 49.545, lon: 20.12, tags: { natural: 'peak', name: 'Czoło', ele: '1259' } },
      { type: 'node', lat: 49.6, lon: 20.4, tags: { natural: 'peak', name: 'Poza', ele: '900' } }, // poza bbox
      { type: 'node', lat: 49.541, lon: 20.111, tags: { natural: 'peak', ele: '1000' } }, // bez nazwy
      { type: 'way', center: { lat: 49.543, lon: 20.115 }, tags: { tourism: 'alpine_hut', name: 'Schronisko' } },
    ],
  };
  const gj = punktyGeojson(osm, [20.0, 49.5, 20.2, 49.6]);
  const p = Object.fromEntries(gj.features.map((f) => [f.properties.n, f.properties]));
  assert.deepEqual(Object.keys(p).sort(), ['Czoło', 'Schronisko', 'Turbacz']);
  assert.equal(p.Turbacz.r, 1); // najwyższy
  assert.equal(p['Czoło'].r, 4); // 0,9 km od wyższego Turbacza
  assert.equal(p.Schronisko.t, 'schronisko');
  assert.equal(gj.features[0].properties.n, 'Turbacz'); // ważniejsze najpierw
});

import { nazwaDem, kafelki, uprosc, izolinie } from '../narzedzia/poziomice.mjs';

test('poziomice: nazwy kafelków DEM, kafelki mapy, upraszczanie', () => {
  assert.equal(nazwaDem(49, 20), 'Copernicus_DSM_COG_10_N49_00_E020_00_DEM');
  assert.equal(nazwaDem(50, 15), 'Copernicus_DSM_COG_10_N50_00_E015_00_DEM');
  // bbox Gorców na z11: 8 × 5 kafelków (jak w budowie: 40)
  assert.equal(kafelki([19.55, 49.45, 20.75, 49.95], 11).length, 40);
  assert.deepEqual(uprosc([[0, 0], [1, 0.1], [2, 0], [3, 0]], 1), [[0, 0], [3, 0]]);
});

test('poziomice: izolinie stożka co 10 m, bez brzegów siatki', () => {
  const n = 64;
  const v = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) v[y * n + x] = 100 - Math.hypot(x - 32, y - 32);
  const linie = izolinie(v, n, 4, 10);
  const wysokosci = [...new Set(linie.map((l) => l.ele))].sort((a, b) => a - b);
  // najniżej na rogach ok. 55 m, szczyt 100 m
  assert.deepEqual(wysokosci, [60, 70, 80, 90, 100].filter((h) => wysokosci.includes(h)));
  assert.ok(wysokosci.includes(70) && wysokosci.includes(90));
  // okrąg 90 m (promień 10 px) leży w środku: pełna, zamknięta linia w układzie kafelka 4096
  const o = linie.find((l) => l.ele === 90).punkty;
  const [cx, cy] = [(32 + 0.5 - 4) * 4096 / 56, (32 + 0.5 - 4) * 4096 / 56];
  for (const [x, y] of o) assert.ok(Math.abs(Math.hypot(x - cx, y - cy) - 10 * 4096 / 56) < 80);
});

import { terrarium, zTerrarium, png } from '../narzedzia/teren.mjs';
import { inflateSync } from 'node:zlib';

test('teren: kodowanie terrarium z krokiem 0,25 m i poprawny PNG', () => {
  for (const h of [0, 1310.3, 2499.9, -12.6]) {
    const [r, g, b] = terrarium(h);
    assert.ok(Math.abs(zTerrarium(r, g, b) - h) <= 0.125 + 1e-9, `${h}`);
  }
  assert.deepEqual(terrarium(0), [128, 0, 0]);
  // PNG 2×2: sygnatura, IHDR, a po rozpakowaniu IDAT wiersze z bajtem filtra
  const rgb = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const plik = png(rgb, 2, 2);
  assert.equal(plik.subarray(1, 4).toString('ascii'), 'PNG');
  assert.equal(plik.readUInt32BE(16), 2);
  const idat = plik.indexOf('IDAT');
  const dl = plik.readUInt32BE(idat - 4);
  const surowe = inflateSync(plik.subarray(idat + 4, idat + 4 + dl));
  assert.equal(surowe.length, 2 * (1 + 6));
});

import { typPrzeszkody, pierscienie, doGeojson as przeszkodyGeojson } from '../narzedzia/przeszkody.mjs';

test('przeszkody: typy z tagów OSM, pierścienie relacji, linie i wielokąty', () => {
  assert.equal(typPrzeszkody({ natural: 'cliff' }), 'urwisko');
  assert.equal(typPrzeszkody({ boundary: 'protected_area', protect_class: '2' }), 'park');
  assert.equal(typPrzeszkody({ boundary: 'protected_area', protect_class: '5' }), null);
  const g = (pkt) => pkt.map(([lon, lat]) => ({ lon, lat }));
  // pierścień z dwóch kawałków, drugi w odwrotnym kierunku
  const r = pierscienie([
    { role: 'outer', geometry: g([[0, 0], [1, 0], [1, 1]]) },
    { role: 'outer', geometry: g([[0, 0], [0, 1], [1, 1]]) },
    { role: 'inner', geometry: g([[0.2, 0.2], [0.3, 0.2], [0.2, 0.2]]) },
  ]);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0][0], r[0].at(-1));
  const gj = przeszkodyGeojson({ elements: [
    { type: 'way', tags: { natural: 'cliff' }, geometry: g([[20, 49], [20.001, 49.001]]) },
    { type: 'way', tags: { natural: 'water' }, geometry: g([[20, 49], [20.01, 49], [20.01, 49.01], [20, 49]]) },
    { type: 'relation', tags: { boundary: 'national_park', name: 'TPN' }, members: [{ role: 'outer', geometry: g([[20, 49], [21, 49], [21, 50], [20, 49]]) }] },
  ] });
  assert.deepEqual(gj.features.map((f) => [f.properties.t, f.geometry.type]), [['urwisko', 'LineString'], ['woda', 'Polygon'], ['park', 'Polygon']]);
  assert.equal(gj.features[2].properties.n, 'TPN');
});

