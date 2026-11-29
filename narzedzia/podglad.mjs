// Podgląd paczki w przeglądarce (MapLibre GL JS + PMTiles), bez aplikacji na telefon.
//
// Użycie: node narzedzia/podglad.mjs [port] [id-regionu]
//   potem otwórz http://localhost:<port>/
//
// Serwer obsługuje nagłówek Range, bo PMTiles czyta plik kawałkami.

import { createServer } from 'node:http';
import { createReadStream, statSync, existsSync } from 'node:fs';
import { resolve, extname, dirname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2] || 8765);
const region = process.argv[3] || 'wyspowy-gorce';

const TYPY = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.geojson': 'application/geo+json',
  '.pmtiles': 'application/octet-stream',
  '.js': 'text/javascript',
};

const strona = `<!doctype html>
<html lang="pl"><head><meta charset="utf-8"><title>MapyChodzone – podgląd ${region}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://unpkg.com/maplibre-gl@5/dist/maplibre-gl.css">
<script src="https://unpkg.com/maplibre-gl@5/dist/maplibre-gl.js"></script>
<script src="https://unpkg.com/pmtiles@4/dist/pmtiles.js"></script>
<style>html,body,#mapa{margin:0;height:100%}#info{position:absolute;top:8px;left:8px;background:#fffd;padding:4px 8px;font:13px sans-serif;border-radius:4px}</style>
</head><body><div id="mapa"></div><div id="info"></div>
<script>
const protokol = new pmtiles.Protocol();
maplibregl.addProtocol('pmtiles', protokol.tile);
fetch('/build/styl.json').then(r => r.text()).then(t => {
  const baza = location.origin;
  t = t.replaceAll('{PACZKA}', baza + '/build/${region}.pmtiles')
       .replaceAll('{SZLAKI}', baza + '/build/${region}-szlaki.pmtiles')
       .replaceAll('{PUNKTY}', baza + '/build/${region}-punkty.geojson')
       .replaceAll('{POZIOMICE}', baza + '/build/${region}-poziomice.pmtiles')
       .replaceAll('{TEREN}', baza + '/build/${region}-teren.pmtiles')
       .replaceAll('{GLIFY}', 'https://protomaps.github.io/basemaps-assets/fonts')
       .replaceAll('{SPRITE}', 'https://protomaps.github.io/basemaps-assets/sprites/v4')
       // w stylu fonty mają nazwy bez spacji (jak katalogi na telefonie), serwer Protomaps – ze spacjami
       .replaceAll('"NotoSans-Regular"', '"Noto Sans Regular"')
       .replaceAll('"NotoSans-Medium"', '"Noto Sans Medium"')
       .replaceAll('"NotoSans-Italic"', '"Noto Sans Italic"');
  const params = new URLSearchParams(location.search);
  const map = new maplibregl.Map({
    container: 'mapa', style: JSON.parse(t),
    center: [Number(params.get('lon') || 20.11), Number(params.get('lat') || 49.545)],
    zoom: Number(params.get('z') || 13),
  });
  window.mapa = map;
  map.addControl(new maplibregl.NavigationControl());
  map.addControl(new maplibregl.ScaleControl());
  const info = () => document.getElementById('info').textContent =
    'z ' + map.getZoom().toFixed(1) + '  ' + map.getCenter().lat.toFixed(4) + ', ' + map.getCenter().lng.toFixed(4);
  map.on('move', info); map.on('load', info);
  map.on('error', e => console.error('Błąd mapy:', e.error && e.error.message));
});
</script></body></html>`;

createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': TYPY['.html'] });
    return res.end(strona);
  }
  const plik = normalize(resolve(ROOT, '.' + decodeURIComponent(url.pathname)));
  if (!plik.startsWith(ROOT + sep) || !existsSync(plik)) {
    res.writeHead(404);
    return res.end('brak');
  }
  const rozmiar = statSync(plik).size;
  const typ = TYPY[extname(plik)] || 'application/octet-stream';
  const zakres = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (zakres) {
    const od = Number(zakres[1]);
    const doo = zakres[2] ? Math.min(Number(zakres[2]), rozmiar - 1) : rozmiar - 1;
    res.writeHead(206, {
      'Content-Type': typ,
      'Content-Range': `bytes ${od}-${doo}/${rozmiar}`,
      'Content-Length': doo - od + 1,
      'Accept-Ranges': 'bytes',
    });
    return createReadStream(plik, { start: od, end: doo }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': typ, 'Content-Length': rozmiar, 'Accept-Ranges': 'bytes' });
  createReadStream(plik).pipe(res);
}).listen(port, () => console.log(`Podgląd: http://localhost:${port}/`));
