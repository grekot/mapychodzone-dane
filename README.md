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
| `<region>-szlaki.geojson` | szlaki piesze z relacji OSM `route=hiking|foot`, kolor z `osmc:symbol` |
| `<region>-punkty.geojson` | szczyty z rangą (izolacja), schroniska, chatki, przełęcze, wiaty, źródła, wieże i punkty widokowe (od formatu 2) |

Pliki tras BRouter (`*.rd5`) aplikacja pobiera bezpośrednio z
[brouter.de/brouter/segments4](https://brouter.de/brouter/segments4/).

## Regiony

Lista w [`regiony.json`](regiony.json): 7 paczek z polskimi górami, z pasem ok. 15 km za granicą.

## Budowa paczki (Windows, Git Bash)

Potrzebne: Node.js 24, [`pmtiles`](https://github.com/protomaps/go-pmtiles/releases) w PATH.

```bash
npm install
REGION=wyspowy-gorce
BBOX=$(node -e "const r=require('./regiony.json').regiony.find(r=>r.id==='$REGION');console.log(r.bbox.join(','))")
pmtiles extract https://build.protomaps.com/20261126.pmtiles build/$REGION.pmtiles --bbox=$BBOX
node narzedzia/szlaki.mjs $REGION build/$REGION-szlaki.geojson
node narzedzia/punkty.mjs $REGION build/$REGION-punkty.geojson
node narzedzia/styl.mjs build/styl.json
node narzedzia/katalog.mjs 2026-11-26 --wydanie dane-2026-11-27
npm test
```

Podgląd w przeglądarce: `node narzedzia/podglad.mjs 8765 wyspowy-gorce`, potem http://localhost:8765/.

## Licencje

- Dane mapy i szlaków: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, licencja **ODbL**.
- Mapa bazowa: [Protomaps](https://protomaps.com) (dane OSM, ODbL).
- Styl: na podstawie [`@protomaps/basemaps`](https://github.com/protomaps/basemaps) (BSD-3-Clause).
- Kod narzędzi w tym repozytorium: MIT.
