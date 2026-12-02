# MapyChodzone – dane map

Paczki map offline dla aplikacji **MapyChodzone** (piesza mapa turystyczna na Androida, kod w
[`grekot/T_rex_3`](https://github.com/grekot/T_rex_3), folder `mapychodzone/`).

Gotowe paczki leżą w [Releases](../../releases). Aplikacja czyta
`releases/latest/download/katalog.json` i pobiera z tego samego wydania wybrane regiony.

## Co jest w wydaniu

| Plik | Zawartość |
|---|---|
| `katalog.json` | lista regionów, rozmiary, sumy SHA-256, potrzebne pliki tras BRouter |
| `styl.json` | styl mapy (MapLibre) ze znacznikami `{PACZKA}`, `{SZLAKI}`, `{PUNKTY}`, `{GLIFY}`, `{SPRITE}` podmienianymi w aplikacji |
| `<region>.pmtiles` | mapa bazowa regionu (wycinek [Protomaps Basemap](https://docs.protomaps.com/basemaps/downloads), schemat v4) |
| `<region>-szlaki.pmtiles` | szlaki piesze z relacji OSM `route=hiking|foot`, kolor z `osmc:symbol`, jako kafelki wektorowe z8–14 (warstwa `szlaki`; z GeoJSON przez `szlaki_kafelki.mjs`) |
| `<region>-punkty.geojson` | szczyty z rangą (izolacja), schroniska, chatki, przełęcze, wiaty, źródła, wieże i punkty widokowe (od formatu 2), parkingi ogólnodostępne do 300 m od szlaku (od 2.12.2026; najbliższy początkowi szlaku ma rangę 3) |
| `<region>-poziomice.pmtiles` | poziomice z Copernicus DEM GLO-30: z11 co 50 m, z12 co 10 m (od formatu 3) |
| `<region>-teren.pmtiles` | model terenu (PNG terrarium, z8–z12) do cieniowania rzeźby i trasy na przełaj (od formatu 3) |
| `<region>-przeszkody.geojson` | urwiska, woda, rzeki, piargi, skała i parki narodowe z OSM do trasy na przełaj (od formatu 3) |

Poza GitHubem, tylko w R2 (czytane online przez Workera): `szlaki-europa.pmtiles` – szlaki piesze
całej Europy w tym samym formacie co `<region>-szlaki.pmtiles` (pole `szlakiEuropa` w katalogu; plik
może mieć ponad 2 GB, czyli więcej niż limit pliku wydania). Aplikacja rysuje nimi szlaki poza regionami
i na ich granicach zamiast obrazków Waymarked Trails.

Pliki tras BRouter (`*.rd5`) aplikacja pobiera bezpośrednio z
[brouter.de/brouter/segments4](https://brouter.de/brouter/segments4/).

## Regiony

Lista w [`regiony.json`](regiony.json): 14 paczek – 7 z polskimi górami (z pasem ok. 15 km za granicą),
3 słowackie i 4 czeskie (pole `grupa`: Polska, Słowacja, Czechy). Pozostałe pasma Europy są zaplanowane,
ale na razie wstrzymane. Budowa regionów spoza Polski: `bash log/zbuduj_europa.sh` (wznawialna).

## Budowa paczki (Windows, Git Bash)

Potrzebne: Node.js 24, [`pmtiles`](https://github.com/protomaps/go-pmtiles/releases) w PATH.

```bash
npm install
REGION=wyspowy-gorce
BBOX=$(node -e "const r=require('./regiony.json').regiony.find(r=>r.id==='$REGION');console.log(r.bbox.join(','))")
pmtiles extract https://build.protomaps.com/20261126.pmtiles build/$REGION.pmtiles --bbox=$BBOX
node narzedzia/szlaki.mjs $REGION build/$REGION-szlaki.geojson
node narzedzia/szlaki_kafelki.mjs $REGION        # → build/$REGION-szlaki.pmtiles
node narzedzia/punkty.mjs $REGION build/$REGION-punkty.geojson
node narzedzia/przeszkody.mjs $REGION build/$REGION-przeszkody.geojson
node narzedzia/poziomice.mjs $REGION --dem C:/TMP/mapy-pobrane/dem   # DEM pobierany raz do katalogu podręcznego
node narzedzia/teren.mjs $REGION --dem C:/TMP/mapy-pobrane/dem
node narzedzia/styl.mjs build/styl.json
node narzedzia/katalog.mjs 2026-11-27 --wydanie dane-2026-11-27b
npm test
node narzedzia/wydaj.mjs   # szkic wydania, wysłanie plików, publikacja jako latest (token z git credential)
```

Poprawka opublikowanego wydania bez przebudowy map (np. nowe punkty i styl): przebudować te pliki,
`node narzedzia/katalog.mjs <data> --wydanie <ten sam tag>`, potem `node narzedzia/wydaj.mjs --popraw`
(podmienia tylko pliki o innej sumie SHA-256, katalog na końcu; telefon przy aktualizacji regionu
pobiera tylko je). Punkty: `OSM_PAMIEC=<katalog>` zapamiętuje odpowiedzi Overpass do ponownego użycia.

Szlaki Europy (kilka godzin; osmium w Dockerze, bo nie ma go dla Windows): opis kroków na początku
[`narzedzia/szlaki_europa.mjs`](narzedzia/szlaki_europa.mjs). Plik OSM Europy z Geofabrik (ok. 36 GB),
osmium zostawia z niego relacje szlaków (ok. 0,7 GB) i zapisuje je jako tekst OPL, skrypt dzieli go na
komórki z6 i robi z nich `build/szlaki-europa.pmtiles` i `build/szlaki-europa.json` (zasięg dla katalogu).
W Git Bash przed `docker run`: `MSYS_NO_PATHCONV=1` (inaczej ścieżki w kontenerze, np. `/d`, stają się `D:/`).

Podgląd w przeglądarce: `node narzedzia/podglad.mjs 8765 wyspowy-gorce`, potem http://localhost:8765/.

## Licencje

- Dane mapy i szlaków: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, licencja **ODbL**.
- Mapa bazowa: [Protomaps](https://protomaps.com) (dane OSM, ODbL).
- Poziomice i model terenu: Copernicus DEM GLO-30 © DLR e.V. 2010-2014 i © Airbus Defence and Space GmbH 2014-2018, udostępnione w ramach programu Copernicus przez UE i ESA.
- Styl: na podstawie [`@protomaps/basemaps`](https://github.com/protomaps/basemaps) (BSD-3-Clause).
- Kod narzędzi w tym repozytorium: MIT.
