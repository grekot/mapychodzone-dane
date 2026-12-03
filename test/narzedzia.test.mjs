import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { kolorSzlaku, doGeojson, jedenNaKolor } from '../narzedzia/szlaki.mjs';
import { czytelneMiejscowosci } from '../narzedzia/styl.mjs';
import { plikiRd5 } from '../narzedzia/katalog.mjs';

test('kolor szlaku z osmc:symbol, potem z colour', () => {
  assert.equal(kolorSzlaku({ 'osmc:symbol': 'red:white:red_bar' }), 'red');
  assert.equal(kolorSzlaku({ 'osmc:symbol': 'Yellow:white:yellow_bar' }), 'yellow');
  assert.equal(kolorSzlaku({ 'osmc:symbol': 'grey:white:grey_bar' }), 'gray');
  assert.equal(kolorSzlaku({ colour: 'blue' }), 'blue');
  assert.equal(kolorSzlaku({ colour: '#FF0000' }), 'red');
  assert.equal(kolorSzlaku({}), 'gray');
});

test('szlak bez koloru: czerwony w Słowenii i Austrii, szary w Polsce, jawnie szary zostaje szary', () => {
  const rel = (id, tags, lon, lat) => ({
    type: 'relation', id, tags: { route: 'hiking', ...tags },
    members: [{ type: 'way', ref: id, role: '', geometry: [{ lon, lat }, { lon: lon + 0.001, lat }] }],
  });
  const gj = doGeojson({ elements: [
    rel(1, { name: 'Alpe Adria Trail' }, 13.785, 46.46), // Jasna, Słowenia
    rel(2, {}, 13.4, 47.3), // Austria
    rel(3, {}, 20.0, 49.5), // Polska
    rel(4, { 'osmc:symbol': 'grey:white:grey_bar' }, 13.785, 46.47),
    rel(5, {}, 8.5, 47.0), // Szwajcaria
  ] });
  assert.deepEqual(gj.features.map((f) => [f.properties.id, f.properties.k]), [[1, 'red'], [2, 'red'], [3, 'gray'], [4, 'gray'], [5, 'gray']]);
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

test('jedna linia na kolor: trzy niebieskie szlaki pod Monte Lussari to jedna niebieska', () => {
  const geom = [
    { lat: 46.50, lon: 13.54 },
    { lat: 46.49, lon: 13.54 },
  ];
  const rel = (id, tags) => ({ type: 'relation', id, tags, members: [{ type: 'way', ref: 10, role: '', geometry: geom }] });
  const gj = doGeojson({
    elements: [
      rel(141530, { 'osmc:symbol': 'red:red:white_stripe:613:black', ref: '613' }),
      rel(8552845, { 'osmc:symbol': 'blue:blue::α:white', name: 'Cammino Celeste' }),
      rel(17653320, { 'osmc:symbol': 'blue:blue:shell_modern', name: 'Jakobova pot' }),
      rel(7233567, { 'osmc:symbol': 'blue:white:blue_circle', ref: 'VertSPDT' }),
      rel(2791249, { name: 'Sentiero del Pellegrino' }),
      rel(12684904, { name: 'Alpe Adria Trail R4' }),
    ],
  });
  assert.equal(gj.features.length, 6);
  const linie = jedenNaKolor(gj).features.map((f) => f.properties);
  // we Włoszech szlaki bez koloru są czerwone (CAI), więc łączą się z czerwonym 613
  assert.deepEqual(linie.map((p) => [p.k, p.i, p.n]), [['red', 0, 2], ['blue', 1, 2]]);
  assert.equal(linie[1].s, 'Cammino Celeste · Jakobova pot');
  assert.equal(linie[1].r, 'VertSPDT');
  assert.equal(linie[0].s, 'Sentiero del Pellegrino · Alpe Adria Trail R4');
  assert.equal(linie[0].r, '613');
  // inny odcinek (inne współrzędne) osobno
  const dwa = jedenNaKolor({ type: 'FeatureCollection', features: [gj.features[0], { ...gj.features.find((f) => f.properties.k === 'blue'), geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] } }] });
  assert.deepEqual(dwa.features.map((f) => [f.properties.k, f.properties.i, f.properties.n]), [['red', 0, 1], ['blue', 0, 1]]);
});

test('nazwy miejscowości: tylko pierwsza z wielojęzycznych, ciemniej, miasta grubiej', () => {
  const w = { layout: { 'text-field': ['format', ['coalesce', ['get', 'name:pl'], ['get', 'name']], {}, ['case', ['is-supported-script', ['get', 'name']], 'a', 'b']] }, paint: {} };
  czytelneMiejscowosci(w);
  const tekst = JSON.stringify(w.layout['text-field']);
  assert.ok(tekst.includes('"index-of"," / "'));
  assert.deepEqual(w.layout['text-field'].slice(0, 2), ['case', ['has', 'script']]);
  assert.ok(tekst.includes('["is-supported-script",["get","name"]]'));
  assert.equal(w.paint['text-halo-color'], '#ffffff');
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

import { doGeojson as punktyGeojson, rangaSzczytu, wysokosc, typPunktu, blisko, koncowkiSzlakow } from '../narzedzia/punkty.mjs';

test('punkty: parkingi tylko ogólnodostępne i przy szlaku, płatne oznaczone', () => {
  assert.equal(typPunktu({ amenity: 'parking' }), 'parking');
  assert.equal(typPunktu({ amenity: 'parking', access: 'customers' }), null);
  assert.equal(typPunktu({ amenity: 'parking', access: 'private' }), null);
  assert.equal(typPunktu({ amenity: 'parking', parking: 'underground' }), null);
  // szlak wzdłuż równoleżnika 49.5 od 20.0 do 20.1
  const szlaki = { features: [{ geometry: { type: 'LineString', coordinates: [[20.0, 49.5], [20.1, 49.5]] } }] };
  const przy = blisko(szlaki);
  assert.equal(przy(20.05, 49.5015), true); // ok. 170 m
  assert.equal(przy(20.05, 49.504), false); // ok. 440 m
  assert.equal(przy(20.1025, 49.5), true); // za końcem szlaku, ok. 180 m
  const osm = {
    elements: [
      { type: 'way', center: { lat: 49.501, lon: 20.003 }, tags: { amenity: 'parking', name: 'Parking pod szlakiem', fee: 'yes' } },
      { type: 'node', lat: 49.5005, lon: 20.06, tags: { amenity: 'parking' } }, // bez nazwy, przy szlaku
      { type: 'node', lat: 49.55, lon: 20.06, tags: { amenity: 'parking', name: 'Daleko' } },
    ],
  };
  // trasa z dwóch odcinków: końce 20.0 i 20.1, styk w 20.05 to nie koniec
  const dwa = {
    features: [
      { properties: { id: 1 }, geometry: { type: 'LineString', coordinates: [[20.0, 49.5], [20.05, 49.5]] } },
      { properties: { id: 1 }, geometry: { type: 'LineString', coordinates: [[20.05, 49.5], [20.1, 49.5]] } },
    ],
  };
  assert.deepEqual(koncowkiSzlakow(dwa).features.map((f) => f.geometry.coordinates[0]), [[20.0, 49.5], [20.1, 49.5]]);
  const koncowki = koncowkiSzlakow(dwa).features.map((f) => f.geometry.coordinates[0]);
  // drugi parking przy tym samym początku, dalej niż pierwszy: tylko najbliższy dostaje rangę 3
  osm.elements.push({ type: 'node', lat: 49.5, lon: 20.004, tags: { amenity: 'parking', name: 'Drugi' } });
  const gj = punktyGeojson(osm, [20.0, 49.4, 20.2, 49.6], { przy, koncowki });
  assert.deepEqual(gj.features.map((f) => f.properties), [
    { t: 'parking', r: 3, n: 'Parking pod szlakiem', p: 1 }, // ok. 250 m od początku szlaku
    { t: 'parking', r: 4 }, // przy szlaku, 4 km od końców
    { t: 'parking', r: 4, n: 'Drugi' }, // ok. 290 m od początku, ale dalej niż pierwszy
  ]);
  assert.equal(punktyGeojson(osm, [20.0, 49.4, 20.2, 49.6]).features.length, 0, 'bez szlaków bez parkingów');
});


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


import { writeFileSync as zapisz, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as polacz } from 'node:path';
import { czytajOpl, odkoduj, granice, kafelkiKomorki, komorkiProstokata, dziel } from '../narzedzia/szlaki_europa.mjs';
import { readFileSync as czytajPlik, readdirSync as pliki } from 'node:fs';
import { doGeojson as szlakiGeojson } from '../narzedzia/szlaki.mjs';
import { kafelkiSzlakow } from '../narzedzia/szlaki_kafelki.mjs';

test('szlaki Europy: OPL z osmium → te same szlaki co z Overpass, kafelki tylko z komórki z6', async () => {
  assert.equal(odkoduj('Szlak%20%im.%2c%Kowalskiego'), 'Szlak im.,Kowalskiego');
  const plik = polacz(mkdtempSync(polacz(tmpdir(), 'opl-')), 'z6-35-21.opl');
  zapisz(
    plik,
    [
      'n1 T x20.0 y49.5',
      'w10 Thighway=path Nn1x20.0y49.5,n2x20.01y49.51,n3x20.02y49.52',
      'w11 Thighway=track Nn3x20.02y49.52,n4x',
      'r100 Troute=hiking,osmc:symbol=red:white:red_bar,name=Czerwony%20%szlak Mw10@,w11@,n1@guidepost',
      'r101 Troute=foot,colour=blue Mw10@forward',
      '',
    ].join('\n'),
  );
  const osm = await czytajOpl(plik);
  assert.equal(osm.elements.length, 2);
  assert.deepEqual(osm.elements[0].tags, { route: 'hiking', 'osmc:symbol': 'red:white:red_bar', name: 'Czerwony szlak' });
  const gj = szlakiGeojson(osm);
  // droga w11 ma jeden punkt ze współrzędnymi: pominięta; w10 wspólna dla czerwonego i niebieskiego
  assert.deepEqual(
    gj.features.map((f) => [f.properties.k, f.properties.i, f.properties.n]),
    [['red', 0, 2], ['blue', 1, 2]],
  );
  const [w, s, e, n] = granice(6, 35, 21);
  assert.ok(w < 20 && e > 20.02 && s < 49.5 && n > 49.52);
  const kafle = [...kafelkiKomorki(gj, 35, 21)];
  // po kawałkach z8 te same kafelki co z całej komórki naraz
  assert.deepEqual(kafle.map(([z, x, y]) => `${z}/${x}/${y}`).sort(), kafelkiSzlakow(gj, granice(6, 35, 21)).filter(([z, x, y]) => x >> (z - 6) === 35 && y >> (z - 6) === 21).map(([z, x, y]) => `${z}/${x}/${y}`).sort());
  assert.ok(kafle.length > 0);
  assert.ok(kafle.every(([z, x, y]) => x >> (z - 6) === 35 && y >> (z - 6) === 21));
  // komórki z6: Tatry tylko w 35/21, droga przez granicę komórek (22.5°) w obu
  assert.deepEqual(komorkiProstokata([20.0, 49.5, 20.02, 49.52]), [35 * 64 + 21]);
  assert.deepEqual(komorkiProstokata([22.4, 49.5, 22.6, 49.52]), [35 * 64 + 21, 36 * 64 + 21]);
});

test('szlaki Europy: podział OPL na komórki – droga tam, gdzie leży, relacja przy swoich drogach', async () => {
  const kat = mkdtempSync(polacz(tmpdir(), 'dziel-'));
  const plik = polacz(kat, 'wszystko.opl');
  zapisz(
    plik,
    [
      'w10 Thighway=path Nn1x20.0y49.5,n2x20.01y49.51',
      'w11 Thighway=path Nn3x22.4y49.5,n4x22.6y49.5',
      'w12 Thighway=path Nn5x13.6y46.5,n6x13.61y46.51',
      'r100 Troute=hiking Mw10@,w11@',
      'r101 Troute=hiking Mw12@,n5@guidepost',
      'r102 Troute=hiking Mw999@',
      '',
    ].join('\n'),
  );
  const wynik = polacz(kat, 'opl');
  await dziel(plik, wynik);
  const komorka = (x, y) => czytajPlik(polacz(wynik, `z6-${x}-${y}.opl`), 'utf8').trim().split('\n').map((l) => l.split(' ')[0]);
  assert.deepEqual(pliki(wynik).sort(), ['z6-34-22.opl', 'z6-35-21.opl', 'z6-36-21.opl']);
  assert.deepEqual(komorka(35, 21), ['w10', 'w11', 'r100']);
  assert.deepEqual(komorka(36, 21), ['w11', 'r100']);
  assert.deepEqual(komorka(34, 22), ['w12', 'r101']);
  const osm = await czytajOpl(polacz(wynik, 'z6-35-21.opl'));
  assert.equal(osm.elements[0].members[1].geometry.length, 2);
});

test('punkty Europy: nazwy szczytów, schronisk i przełęczy do wyszukiwania, ranga z izolacji', async () => {
  const { obiekt, doTsv } = await import('../narzedzia/punkty_europa.mjs');
  const pkt = (tags, lon, lat) => ({ type: 'Feature', properties: tags, geometry: { type: 'Point', coordinates: [lon, lat] } });
  const cechy = [
    pkt({ natural: 'peak', name: 'Slemenova špica', ele: '1911' }, 13.7631, 46.4377),
    pkt({ natural: 'peak', name: 'Triglav', ele: '2864' }, 13.8369, 46.3783),
    pkt({ natural: 'peak', ele: '1500' }, 13.7, 46.4), // bez nazwy – pomijany
    pkt({ natural: 'saddle', name: 'Vršič', 'name:pl': 'Przełęcz Vršič', ele: '1611' }, 13.7433, 46.4329),
    pkt({ natural: 'spring', name: 'Izvir' }, 13.7, 46.4), // źródła nie szukamy w Europie
    { type: 'Feature', properties: { tourism: 'alpine_hut', name: 'Tičarjev dom' }, geometry: { type: 'Polygon', coordinates: [[[13.74, 46.43], [13.75, 46.43], [13.75, 46.44], [13.74, 46.43]]] } },
    pkt({ natural: 'peak', name: 'Triglav', ele: '2864' }, 13.83691, 46.37831), // powtórzony
  ];
  const obiekty = cechy.map(obiekt).filter(Boolean);
  assert.equal(obiekty.length, 5);
  const mb = obiekt(pkt({ natural: 'peak', name: 'Mont Blanc / Monte Bianco', ele: '4807' }, 6.865, 45.833));
  assert.deepEqual([mb.n, mb.o], ['Mont Blanc', 'Mont Blanc / Monte Bianco']);
  const wiersze = doTsv(obiekty).split('\n').map((l) => l.split('\t'));
  // ranga, potem wysokość; Slemenova špica ma ważność 1, bo wyższy Triglav jest ponad 6 km dalej
  assert.deepEqual(wiersze.map((w) => w[1]), ['Triglav', 'Slemenova špica', 'Tičarjev dom', 'Przełęcz Vršič']);
  assert.deepEqual(wiersze[0], ['s', 'Triglav', '', '2864', '1', '13.8369', '46.3783']);
  assert.deepEqual(wiersze[1].slice(0, 5), ['s', 'Slemenova špica', '', '1911', '1']);
  assert.deepEqual(wiersze[2].slice(0, 2), ['h', 'Tičarjev dom']);
  assert.deepEqual(wiersze[3].slice(0, 5), ['p', 'Przełęcz Vršič', 'Vršič', '1611', '3']);
});

test('punkty Europy: miejscowości, ranga z liczby mieszkańców, nazwa polska', async () => {
  const { obiekt, doTsv, ludnosc, filtrMiejscowosci } = await import('../narzedzia/punkty_europa.mjs');
  const pkt = (tags, lon, lat) => ({ type: 'Feature', properties: tags, geometry: { type: 'Point', coordinates: [lon, lat] } });
  assert.deepEqual([ludnosc('26 000'), ludnosc('26,000'), ludnosc('1.234'), ludnosc('~500'), ludnosc('kilka'), ludnosc(undefined)], [26000, 26000, 1234, 500, null, null]);
  assert.equal(filtrMiejscowosci('slovakia'), 'n/place=city,town,village,hamlet');
  assert.equal(filtrMiejscowosci('france'), 'n/place=city,town,village'); // przysiółków we Francji 230 tys.
  const obiekty = [
    pkt({ place: 'hamlet', name: 'Kuźnice' }, 19.9812, 49.2701),
    pkt({ place: 'town', name: 'Zakopane', population: '26 000', ele: '838' }, 19.9496, 49.2992),
    pkt({ place: 'village', name: 'Štrbské Pleso' }, 20.0626, 49.1199),
    pkt({ place: 'city', name: 'Wien', 'name:pl': 'Wiedeń', population: '1982097' }, 16.3726, 48.2084),
    pkt({ place: 'village', name: 'Castelrotto - Kastelruth' }, 11.5596, 46.5677),
    pkt({ place: 'village', name: 'Lom', population: '20000' }, 14.5, 50.6), // duża wieś: ranga 2
    pkt({ place: 'locality', name: 'Hala Gąsienicowa' }, 20.0, 49.24), // nie miejscowość
    pkt({ place: 'town', name: 'Zakopane', population: '26 000', ele: '838' }, 19.9496, 49.2992), // z dwóch wyciągów
  ]
    .map(obiekt)
    .filter(Boolean);
  assert.equal(obiekty.length, 7);
  const wiersze = doTsv(obiekty).split('\n').map((l) => l.split('\t'));
  assert.deepEqual(wiersze.map((w) => w[1]), ['Wiedeń', 'Zakopane', 'Lom', 'Štrbské Pleso', 'Castelrotto', 'Kuźnice']);
  assert.deepEqual(wiersze[0], ['m', 'Wiedeń', 'Wien', '', '1', '16.373', '48.208']);
  assert.deepEqual(wiersze[1], ['t', 'Zakopane', '', '838', '2', '19.950', '49.299']);
  assert.deepEqual(wiersze[2].slice(0, 5), ['v', 'Lom', '', '', '2']);
  assert.deepEqual(wiersze[3].slice(0, 5), ['v', 'Štrbské Pleso', '', '', '3']);
  assert.deepEqual(wiersze[4].slice(0, 3), ['v', 'Castelrotto', 'Castelrotto - Kastelruth']);
  assert.deepEqual(wiersze[5].slice(0, 5), ['o', 'Kuźnice', '', '', '4']);
  // szczyt z dwujęzyczną nazwą z myślnikiem zostaje cały (tylko „ / ” dzieli)
  assert.equal(obiekt(pkt({ natural: 'peak', name: 'Piz Boè - Boèspitze' }, 11.8, 46.5)).n, 'Piz Boè - Boèspitze');
  // nazwa tylko cyrylicą: angielska do szukania, oryginalna obok; bez łacińskiej zostaje cyrylica
  const v = obiekt(pkt({ place: 'village', name: 'Ворохта', 'name:en': 'Vorokhta' }, 24.57, 48.28));
  assert.deepEqual([v.n, v.o], ['Vorokhta', 'Ворохта']);
  assert.equal(obiekt(pkt({ natural: 'peak', name: 'Говерла', 'name:pl': 'Howerla' }, 24.5, 48.16)).n, 'Howerla');
  assert.equal(obiekt(pkt({ natural: 'peak', name: 'Олимп', int_name: 'Olympus' }, 22.35, 40.08)).n, 'Olympus');
  assert.equal(obiekt(pkt({ place: 'hamlet', name: 'Кути' }, 25.0, 48.2)).n, 'Кути');
});
