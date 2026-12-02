import { test } from 'node:test';
import assert from 'node:assert/strict';
import { naglowkiPliku, plikiKatalogu } from '../narzedzia/r2.mjs';

test('R2: nagłówki plików (katalog zawsze świeży, JSON w UTF-8)', () => {
  assert.equal(naglowkiPliku('katalog.json').CacheControl, 'no-cache');
  assert.match(naglowkiPliku('tatry-pieniny-punkty.geojson').ContentType, /charset=utf-8/);
  assert.equal(naglowkiPliku('tlo.pmtiles').ContentType, 'application/octet-stream');
  assert.equal(naglowkiPliku('tlo.pmtiles').CacheControl, 'public, max-age=3600');
});

test('R2: lista plików z katalogu (styl, tło, wszystkie warstwy regionów)', () => {
  const p = (plik) => ({ plik, rozmiar: 1, sha256: 'x' });
  const katalog = {
    styl: p('styl.json'),
    tlo: p('tlo.pmtiles'),
    szlakiEuropa: { ...p('szlaki-europa.pmtiles'), bbox: [0, 0, 1, 1] },
    regiony: [{ mapa: p('a.pmtiles'), szlaki: p('a-szlaki.pmtiles'), punkty: p('a-punkty.geojson') }],
  };
  assert.deepEqual(plikiKatalogu(katalog).map((x) => x.plik), ['styl.json', 'tlo.pmtiles', 'szlaki-europa.pmtiles', 'a.pmtiles', 'a-szlaki.pmtiles', 'a-punkty.geojson']);
});
