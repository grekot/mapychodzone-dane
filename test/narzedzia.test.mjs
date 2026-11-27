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
  assert.deepEqual([...wszystkie].sort(), ['E15_N45', 'E15_N50', 'E20_N45', 'E20_N50']);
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
