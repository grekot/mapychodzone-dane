// Dane map w Cloudflare R2: stąd strona i telefon (bez pobranego regionu) czytają mapę kawałkami.
// Bucket jest prywatny; czytać można tylko przez Workera (worker/), który wpuszcza zalogowanych.
//
// Użycie (wysyłkę robi też narzedzia/wydaj.mjs po wydaniu w GitHub Releases):
//   node narzedzia/r2.mjs wyslij   wysyła build/: styl, mapę tła i pliki regionów z katalog.json,
//                                  na końcu katalog.json (aplikacja nie zobaczy katalogu bez plików)
//   node narzedzia/r2.mjs sprawdz  czy w buckecie są wszystkie pliki z katalogu (rozmiar i suma)
//                                  i czy Worker bez tokenu odmawia (401)
//
// Klucze w .r2.env (w .gitignore). Plik już wysłany (ten sam rozmiar i suma SHA-256 z katalogu,
// zapisana przy obiekcie jako metadane) jest pomijany, więc przerwaną wysyłkę wystarczy powtórzyć.

import { createReadStream, readFileSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Klucze i nazwa bucketu z .r2.env. */
export function ustawienia() {
  const u = {};
  for (const linia of readFileSync(resolve(ROOT, '.r2.env'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linia);
    if (m) u[m[1]] = m[2];
  }
  for (const k of ['R2_KONTO', 'R2_KLUCZ', 'R2_SEKRET', 'R2_BUCKET']) {
    if (!u[k]) throw new Error(`Brak ${k} w .r2.env`);
  }
  return u;
}

/** Nagłówki obiektu: katalog zawsze świeży, reszta na godzinę (jak dawniej w Firebase Hosting). */
export function naglowkiPliku(plik) {
  const json = plik.endsWith('.json') || plik.endsWith('.geojson');
  return {
    ContentType: json ? 'application/json; charset=utf-8' : 'application/octet-stream',
    CacheControl: plik === 'katalog.json' ? 'no-cache' : 'public, max-age=3600',
  };
}

/** Pliki z katalogu (plik, rozmiar, sha256) bez samego katalogu; szlaki Europy tylko tu, nie w GitHub Releases. */
export function plikiKatalogu(katalog) {
  const p = [katalog.styl, ...(katalog.tlo ? [katalog.tlo] : []), ...(katalog.szlakiEuropa ? [katalog.szlakiEuropa] : [])];
  for (const r of katalog.regiony) {
    for (const k of ['mapa', 'szlaki', 'punkty', 'poziomice', 'teren', 'przeszkody']) if (r[k]) p.push(r[k]);
  }
  return p;
}

function klient(u) {
  return new S3Client({
    region: 'auto',
    endpoint: `https://${u.R2_KONTO}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: u.R2_KLUCZ, secretAccessKey: u.R2_SEKRET },
  });
}

async function juzJest(s3, u, plik, rozmiar, sha) {
  try {
    const h = await s3.send(new HeadObjectCommand({ Bucket: u.R2_BUCKET, Key: plik }));
    return h.ContentLength === rozmiar && (sha == null || h.Metadata?.sha256 === sha);
  } catch (e) {
    if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound') return false;
    throw e;
  }
}

async function wyslijPlik(s3, u, plik, sha) {
  const sciezka = resolve(ROOT, 'build', plik);
  // zerwane połączenie: do 3 prób (części do 16 MB, 4 naraz)
  for (let proba = 1; ; proba++) {
    try {
      await new Upload({
        client: s3,
        params: {
          Bucket: u.R2_BUCKET,
          Key: plik,
          Body: createReadStream(sciezka),
          ...naglowkiPliku(plik),
          ...(sha ? { Metadata: { sha256: sha } } : {}),
        },
        partSize: 16 * 1024 * 1024,
        queueSize: 4,
      }).done();
      return;
    } catch (e) {
      if (proba >= 3) throw e;
      console.log(`  ${plik}: błąd (${e.message}), ponawiam`);
      await new Promise((r) => setTimeout(r, 10000 * proba));
    }
  }
}

/** Wysyła build/ do bucketu (pomija pliki już wysłane), na końcu katalog.json. */
export async function wyslij(u) {
  const s3 = klient(u);
  const katalog = JSON.parse(readFileSync(resolve(ROOT, 'build/katalog.json'), 'utf8'));
  let bajty = 0;
  for (const p of plikiKatalogu(katalog)) {
    const rozmiar = statSync(resolve(ROOT, 'build', p.plik)).size;
    if (rozmiar !== p.rozmiar) throw new Error(`${p.plik}: rozmiar inny niż w katalogu`);
    if (await juzJest(s3, u, p.plik, p.rozmiar, p.sha256)) {
      console.log(`  ${p.plik}: już jest`);
      continue;
    }
    const start = Date.now();
    await wyslijPlik(s3, u, p.plik, p.sha256);
    bajty += p.rozmiar;
    console.log(`  ${p.plik}: ${(p.rozmiar / 1e6).toFixed(1)} MB w ${Math.round((Date.now() - start) / 1000)} s`);
  }
  await wyslijPlik(s3, u, 'katalog.json', null);
  console.log(`Wysłano ${(bajty / 1e9).toFixed(2)} GB i katalog ${katalog.wydanie}.`);
}

async function sprawdz(u) {
  const s3 = klient(u);
  const katalog = JSON.parse(readFileSync(resolve(ROOT, 'build/katalog.json'), 'utf8'));
  let brak = 0;
  for (const p of plikiKatalogu(katalog)) {
    if (!(await juzJest(s3, u, p.plik, p.rozmiar, p.sha256))) {
      brak++;
      console.log(`  brak albo inny: ${p.plik}`);
    }
  }
  console.log(brak ? `Brakuje ${brak} plików.` : `Wszystkie ${plikiKatalogu(katalog).length} pliki są w buckecie.`);
  const adres = u.R2_ADRES_WORKERA?.replace(/\/?$/, '/');
  if (!adres) return console.log('Brak R2_ADRES_WORKERA w .r2.env: Workera nie sprawdzam.');
  const bez = await fetch(adres + 'katalog.json', { headers: { Origin: 'https://mapychodzone.web.app' } });
  console.log(`Worker bez tokenu: HTTP ${bez.status} (ma być 401), CORS: ${bez.headers.get('access-control-allow-origin')}`);
}

// uruchomiony wprost (nie zaimportowany przez wydaj.mjs)
if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase()) {
  const polecenie = process.argv[2];
  const akcje = { wyslij, sprawdz };
  if (!akcje[polecenie]) {
    console.log('Użycie: node narzedzia/r2.mjs wyslij | sprawdz');
    process.exit(1);
  }
  await akcje[polecenie](ustawienia());
}
