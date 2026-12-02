// Wydanie paczek: GitHub Releases (pobieranie regionów do telefonu), potem Cloudflare R2
// (mapa online na stronie i w telefonie, przez Workera tylko dla zalogowanych; narzedzia/r2.mjs).
//
// Użycie: node narzedzia/wydaj.mjs
//   Tag i opis z build/katalog.json (pole „wydanie”). Token z `git credential fill` (github.com),
//   nigdzie nie zapisywany. Wydanie powstaje jako szkic, pliki są wysyłane, a na końcu szkic
//   jest publikowany jako „latest” – aplikacja nie zobaczy niepełnego wydania.
//   Ponowne uruchomienie dokończy szkic o tym samym tagu (pomija pliki już wysłane), a gdy wydanie
//   jest już opublikowane, tylko dośle brakujące pliki do R2.
//   R2: klucze w .r2.env; bez tego pliku wysyłka do R2 jest pomijana (z ostrzeżeniem).
//
// node narzedzia/wydaj.mjs --popraw
//   Poprawka opublikowanego wydania (np. nowe punkty i styl bez przebudowy map): podmienia w nim
//   tylko pliki o innej sumie SHA-256 (katalog.json na końcu), potem R2. Telefon po sumach
//   w katalogu pobiera przy aktualizacji regionu tylko zmienione pliki.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ustawienia as ustawieniaR2, wyslij as wyslijDoR2 } from './r2.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'grekot/mapychodzone-dane';
const API = `https://api.github.com/repos/${REPO}`;

/** Suma SHA-256 pliku czytanego strumieniem (mapa tła ma ponad 800 MB). */
function sha256(plik) {
  return new Promise((ok, blad) => {
    const h = createHash('sha256');
    createReadStream(plik)
      .on('data', (d) => h.update(d))
      .on('end', () => ok(h.digest('hex')))
      .on('error', blad);
  });
}

function token() {
  const wynik = execFileSync('git', ['credential', 'fill'], { input: 'protocol=https\nhost=github.com\n\n', encoding: 'utf8' });
  const t = /^password=(.+)$/m.exec(wynik)?.[1];
  if (!t) throw new Error('Brak tokenu GitHub w git credential');
  return t;
}

async function main() {
  const katalog = JSON.parse(readFileSync(resolve(ROOT, 'build/katalog.json'), 'utf8'));
  const tag = katalog.wydanie;
  const t = token();
  const naglowki = { Authorization: `Bearer ${t}`, Accept: 'application/vnd.github+json', 'User-Agent': 'mapychodzone-dane' };
  const api = async (metoda, url, cialo) => {
    // przy zapchanym łączu zapytanie potrafi nie dojść (UND_ERR_CONNECT_TIMEOUT): do 5 prób
    let odp;
    for (let proba = 1; ; proba++) {
      try {
        odp = await fetch(url, {
          method: metoda,
          headers: { ...naglowki, ...(cialo ? { 'Content-Type': 'application/json' } : {}) },
          body: cialo ? JSON.stringify(cialo) : undefined,
        });
        break;
      } catch (e) {
        if (proba >= 5) throw e;
        await new Promise((r) => setTimeout(r, 5000 * proba));
      }
    }
    if (!odp.ok) throw new Error(`${metoda} ${url}: HTTP ${odp.status} ${await odp.text()}`);
    return odp.status === 204 ? null : odp.json();
  };

  const regiony = katalog.regiony.map((r) => r.nazwa).join(', ');
  const opis = [
    `Paczki map MapyChodzone, format ${katalog.format}, dane OSM z ${katalog.daneOsm}.`,
    '',
    `Regiony: ${regiony}.`,
    '',
    'W każdym regionie: mapa bazowa (Protomaps), szlaki, punkty, poziomice i model terenu (Copernicus DEM GLO-30), przeszkody do trasy na przełaj (OSM).',
    'Dane: © OpenStreetMap contributors (ODbL); Copernicus DEM GLO-30 © DLR e.V. 2010-2014 i © Airbus Defence and Space GmbH 2014-2018, Copernicus / UE / ESA.',
  ].join('\n');

  let wydanie = (await api('GET', `${API}/releases?per_page=30`)).find((w) => w.tag_name === tag);
  const popraw = process.argv.includes('--popraw');
  if (wydanie && !wydanie.draft && !popraw) {
    console.log(`Wydanie ${tag} w GitHub Releases już jest opublikowane`);
    return r2();
  }
  if (popraw && !wydanie) throw new Error(`--popraw: nie ma wydania ${tag}`);
  if (popraw) console.log(`Poprawka opublikowanego wydania ${tag}: tylko zmienione pliki`);
  wydanie ??= await api('POST', `${API}/releases`, { tag_name: tag, name: tag, body: opis, draft: true });
  console.log(`${wydanie.draft ? 'Szkic wydania' : 'Wydanie'} ${tag} (id ${wydanie.id})`);

  const pliki = [katalog.styl.plik];
  if (katalog.tlo) pliki.push(katalog.tlo.plik);
  for (const r of katalog.regiony) {
    for (const k of ['mapa', 'szlaki', 'punkty', 'poziomice', 'teren', 'przeszkody']) if (r[k]) pliki.push(r[k].plik);
  }
  // katalog na końcu: przy poprawce telefon nie może zobaczyć nowych sum przed nowymi plikami
  pliki.push('katalog.json');
  const juz = new Map((await api('GET', `${API}/releases/${wydanie.id}/assets?per_page=100`)).map((a) => [a.name, a]));
  for (const plik of pliki) {
    const sciezka = resolve(ROOT, 'build', plik);
    const rozmiar = statSync(sciezka).size;
    const stary = juz.get(plik);
    // ten sam plik: rozmiar i suma SHA-256 (GitHub podaje „digest”); sam rozmiar nie wystarcza,
    // bo poprawiony plik może mieć tyle samo bajtów
    const sha = await sha256(sciezka);
    if (stary && stary.size === rozmiar && stary.state === 'uploaded' && (!stary.digest || stary.digest === `sha256:${sha}`)) {
      console.log(`  ${plik}: już jest`);
      continue;
    }
    // zerwane połączenie (np. po długiej wysyłce dużego pliku): do 3 prób, za każdym razem od nowa
    let odp;
    for (let proba = 1; ; proba++) {
      const teraz = (await api('GET', `${API}/releases/${wydanie.id}/assets?per_page=100`)).find((a) => a.name === plik);
      if (teraz) await api('DELETE', `${API}/releases/assets/${teraz.id}`);
      try {
        odp = await fetch(`https://uploads.github.com/repos/${REPO}/releases/${wydanie.id}/assets?name=${encodeURIComponent(plik)}`, {
          method: 'POST',
          headers: { ...naglowki, 'Content-Type': 'application/octet-stream', 'Content-Length': String(rozmiar) },
          body: createReadStream(sciezka),
          duplex: 'half',
        });
        break;
      } catch (e) {
        console.log(`  ${plik}: próba ${proba} nieudana (${e.message}${e.cause ? `: ${e.cause.code ?? e.cause.message}` : ''})`);
        if (proba >= 3) throw e;
        await new Promise((r) => setTimeout(r, 10000));
      }
    }
    if (!odp.ok) throw new Error(`Wysyłanie ${plik}: HTTP ${odp.status} ${await odp.text()}`);
    console.log(`  ${plik}: ${(rozmiar / 1e6).toFixed(1)} MB`);
  }
  if (wydanie.draft) {
    await api('PATCH', `${API}/releases/${wydanie.id}`, { draft: false, make_latest: 'true' });
    console.log(`Opublikowano ${wydanie.html_url.replace('/untagged-', '/tag/')}`);
  }
  await r2();
}

/** Te same pliki do bucketu R2 (katalog na końcu: mapa online nie zobaczy go bez plików). */
async function r2() {
  if (!existsSync(resolve(ROOT, '.r2.env'))) {
    console.log('UWAGA: brak .r2.env, dane NIE trafiły do R2 (mapa online ma stare dane)');
    return;
  }
  console.log('Cloudflare R2:');
  await wyslijDoR2(ustawieniaR2());
}

main().catch((e) => {
  console.error(`${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ''}`.replace(/Bearer \S+/g, 'Bearer ***'));
  process.exit(1);
});
