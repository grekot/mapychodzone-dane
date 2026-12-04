// Styl mapy MapyChodzone (MapLibre style JSON) → build/styl.json
//
// Użycie: node narzedzia/styl.mjs [plik-wyjściowy]
//
// Podstawa: styl „light” z @protomaps/basemaps (schemat kafelków Protomaps v4, nazwy po polsku),
// do tego:
//   - ścieżki i drogi leśne wyraźniejsze (brązowe), od zoomu 12,
//   - las wyraźnie zielony na jasnym tle (polany i łąki prawie białe, jak na Mapy.com),
//     parki narodowe i rezerwaty tylko granicą (czytelniejsze szlaki i napisy),
//   - warstwa szlaków z kafelków wektorowych (narzedzia/szlaki.mjs → szlaki_kafelki.mjs, warstwa „szlaki”)
//     w kolorach PTTK, z przesunięciem,
//     gdy kilka szlaków idzie tym samym odcinkiem,
//   - warstwa punktów (narzedzia/punkty.mjs): szczyty według rangi już od małego zoomu,
//     schroniska, chatki, przełęcze, wieże i punkty widokowe, wiaty, źródła,
//   - poziomice (narzedzia/poziomice.mjs, od formatu 3): z11 co 50 m, z12 co 20 m, od z13 co 10 m,
//     grubsze i opisane co 50 m; nad lasem i terenem, pod wodą i drogami,
//   - cieniowanie rzeźby (narzedzia/teren.mjs, od formatu 3): warstwa hillshade z modelu terenu,
//     światło z północnego zachodu, delikatne, pod poziomicami,
//   - przy dużym powiększeniu zabudowa, budynki z obrysem, numery domów od z17, krzyżyki cmentarzy
//     oraz kościoły, kapliczki, noclegi, apteki i przystanki z własnymi ikonami (sprite aplikacji
//     od 0.0.29, tool/ikony_mapy.py w repozytorium aplikacji).
//
// Aplikacja podmienia znaczniki na ścieżki plików na telefonie:
//   {PACZKA}  plik .pmtiles regionu (źródło „protomaps”, adres pmtiles://{PACZKA})
//   {SZLAKI}  plik .pmtiles szlaków regionu (źródło „szlaki”, adres pmtiles://{SZLAKI}); od 29.11.2026,
//             wcześniej GeoJSON – aplikacja dla starych paczek zamienia źródło z powrotem na geojson
//   {PUNKTY}  plik GeoJSON punktów regionu
//   {POZIOMICE} plik .pmtiles poziomic regionu (źródło „poziomice”, adres pmtiles://{POZIOMICE})
//   {TEREN}   plik .pmtiles modelu terenu (źródło „teren”, raster-dem terrarium, pmtiles://{TEREN})
//   {GLIFY}   katalog z fontami (…/{fontstack}/{range}.pbf)
//   {SPRITE}  katalog ze sprite'ami (light.json/png, light@2x.json/png)

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { layers, namedFlavor } from '@protomaps/basemaps';

/** Wersja formatu stylu: aplikacja wymaga co najmniej tej, której zna znaczniki. */
export const FORMAT_STYLU = 3;

export const KOLORY_SZLAKOW = {
  red: '#e3000f',
  blue: '#0057b8',
  green: '#00963c',
  yellow: '#f5c400',
  black: '#1a1a1a',
  white: '#ffffff',
  orange: '#ff8200',
  purple: '#8b3fbf',
  brown: '#8b5a2b',
  gray: '#7a7a7a',
};

const OBSZARY_CHRONIONE = ['national_park', 'protected_area', 'nature_reserve'];
const OSM = '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>';
const HALO = { 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 };

function kolorSzlaku() {
  const m = ['match', ['get', 'k']];
  for (const [k, v] of Object.entries(KOLORY_SZLAKOW)) m.push(k, v);
  m.push(KOLORY_SZLAKOW.gray);
  return m;
}

// Szerokość linii jednego szlaku w zależności od zoomu.
const SZER = [
  [9, 1.0],
  [12, 2.0],
  [14, 3.0],
  [17, 5.0],
];

/** Szlaki bez znanego koloru (np. ścieżki dydaktyczne) cieńsze, żeby nie zasłaniały mapy. */
const czySzary = ['==', ['get', 'k'], 'gray'];

function szerokosc(dodaj = 0) {
  return [
    'interpolate',
    ['linear'],
    ['zoom'],
    ...SZER.flatMap(([z, w]) => [z, ['case', czySzary, w * 0.5 + dodaj * 0.6, w + dodaj]]),
  ];
}

// Przesunięcie: szlaki na wspólnym odcinku leżą obok siebie, symetrycznie wokół osi drogi.
function przesuniecie() {
  const czynnik = ['-', ['get', 'i'], ['/', ['-', ['get', 'n'], 1], 2]];
  return ['interpolate', ['linear'], ['zoom'], ...SZER.flatMap(([z, w]) => [z, ['*', czynnik, w + 0.6]])];
}

const nazwa = ['coalesce', ['get', 'n'], ''];
const nazwaIWysokosc = [
  'format',
  nazwa,
  {},
  ['case', ['has', 'e'], ['concat', '\n', ['to-string', ['get', 'e']], ' m'], ''],
  { 'font-scale': 0.85 },
];

/** Kropki pod napisami (bez kolizji, więc pod warstwą napisów bazy). */
const KOLOR_POZIOMIC = '#a07a4e';
const COPERNICUS =
  '<a href="https://spacedata.copernicus.eu/collections/copernicus-digital-elevation-model">Copernicus DEM GLO-30</a> © DLR, Airbus, UE, ESA';

/** Poziomice: osobne warstwy dla gęstości zależnej od zoomu (filtry bez wyrażenia zoom). */
function warstwyPoziomic() {
  const co = (n) => ['==', ['%', ['get', 'ele'], n], 0];
  const linia = (id, minzoom, maxzoom, filter, glowna) => ({
    id,
    type: 'line',
    source: 'poziomice',
    'source-layer': 'poziomice',
    minzoom,
    ...(maxzoom ? { maxzoom } : {}),
    filter,
    paint: {
      'line-color': KOLOR_POZIOMIC,
      'line-opacity': glowna ? 0.7 : 0.5,
      'line-width': glowna
        ? ['interpolate', ['linear'], ['zoom'], 11, 0.6, 14, 1.1, 17, 1.8]
        : ['interpolate', ['linear'], ['zoom'], 12, 0.4, 14, 0.6, 17, 1],
    },
  });
  return [
    linia('poziomice_10', 13, null, ['!', co(50)], false),
    linia('poziomice_20', 12, 13, ['all', co(20), ['!', co(50)]], false),
    linia('poziomice_50', 11, null, co(50), true),
  ];
}

function warstwaCieniowania() {
  return {
    id: 'cieniowanie',
    type: 'hillshade',
    source: 'teren',
    paint: {
      'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 8, 0.45, 12, 0.35, 15, 0.25],
      'hillshade-shadow-color': '#473b2c',
      'hillshade-highlight-color': '#ffffff',
      'hillshade-accent-color': '#5c5040',
      'hillshade-illumination-direction': 315,
    },
  };
}

function warstwaOpisowPoziomic() {
  return {
    id: 'poziomice_opisy',
    type: 'symbol',
    source: 'poziomice',
    'source-layer': 'poziomice',
    minzoom: 13,
    filter: ['==', ['%', ['get', 'ele'], 50], 0],
    layout: {
      'symbol-placement': 'line',
      'symbol-spacing': 400,
      'text-field': ['to-string', ['get', 'ele']],
      'text-font': ['Noto Sans Regular'],
      'text-size': 10,
      'text-padding': 8,
    },
    paint: { 'text-color': '#8a6640', 'text-halo-color': '#ffffff', 'text-halo-width': 1.2 },
  };
}

function warstwyKropekPunktow() {
  const kropka = (id, typy, minzoom, kolor, promien, obrys = '#ffffff') => ({
    id,
    type: 'circle',
    source: 'punkty',
    minzoom,
    filter: ['in', ['get', 't'], ['literal', typy]],
    paint: {
      'circle-color': kolor,
      'circle-radius': ['interpolate', ['linear'], ['zoom'], minzoom, promien, 16, promien * 1.6],
      'circle-stroke-color': obrys,
      'circle-stroke-width': 1.2,
    },
  });
  return [
    kropka('punkty_zrodla', ['zrodlo'], 13, '#1e88e5', 2.6),
    kropka('punkty_wiaty', ['wiata'], 13, '#8d6e63', 2.6),
    kropka('punkty_widoki', ['widok'], 13, '#7b1fa2', 2.4),
    // przełęcze od z13: w Tatrach jest ich ok. 700, na z11–12 zasypywały mapę białymi kropkami
    kropka('punkty_przelecze', ['przelecz'], 13, '#ffffff', 2.4, '#4a3020'),
    kropka('punkty_wieze', ['wieza'], 11, '#7b1fa2', 3.2),
    kropka('punkty_chatki', ['chatka'], 10, '#a1887f', 3.6),
    kropka('punkty_schroniska', ['schronisko'], 9, '#c62828', 4.2),
    // parking: niebieskie kółko z białym „P” (prośba z 2.12.2026; tylko parkingi przy szlakach):
    // przy początku lub końcu szlaku (r 3) od z12, inne (np. w mieście na szlaku) od z14
    ...parking(3, 12),
    ...parking(4, 14),
  ];
}

function parking(ranga, minzoom) {
  const filtr = ['all', ['==', ['get', 't'], 'parking'], ['==', ['get', 'r'], ranga]];
  return [
    {
      id: `punkty_parkingi_${ranga}`,
      type: 'circle',
      source: 'punkty',
      minzoom,
      filter: filtr,
      paint: {
        'circle-color': '#1565c0',
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 5.5, 16, 8.8],
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.2,
      },
    },
    {
      id: `punkty_parkingi_${ranga}_p`,
      type: 'symbol',
      source: 'punkty',
      minzoom,
      filter: filtr,
      layout: {
        'text-field': 'P',
        'text-font': ['Noto Sans Medium'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 12, 8.5, 16, 13.5],
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: { 'text-color': '#ffffff' },
    },
  ];
}

/** Napisy punktów, od najmniej do najbardziej ważnych (ostatnie mają pierwszeństwo). */
function warstwyNapisowPunktow() {
  const napis = (id, filtr, minzoom, { rozmiar = [11, 12], kolor = '#3e2a1c', font = 'Noto Sans Regular', ikona } = {}) => {
    const layout = {
      'text-font': [font],
      'text-size': ['interpolate', ['linear'], ['zoom'], minzoom, rozmiar[0], 16, rozmiar[1]],
      'text-field': id.startsWith('szczyty') ? nazwaIWysokosc : nazwa,
      // napis pod punktem, a gdy tam brak miejsca – nad, z boku
      'text-variable-anchor': ['top', 'bottom', 'right', 'left'],
      'text-radial-offset': 0.7,
      'text-max-width': 8,
      'text-optional': true,
      'symbol-sort-key': ['-', 0, ['coalesce', ['get', 'e'], 0]],
    };
    if (ikona) {
      layout['icon-image'] = ikona;
      layout['icon-size'] = 0.8;
    }
    return { id, type: 'symbol', source: 'punkty', minzoom, filter: filtr, layout, paint: { 'text-color': kolor, ...HALO } };
  };
  const szczyt = (r) => ['all', ['==', ['get', 't'], 'szczyt'], ['==', ['get', 'r'], r]];
  const typ = (...t) => ['in', ['get', 't'], ['literal', t]];
  const parkingi = napis('parkingi_napisy', typ('parking'), 15, { rozmiar: [10, 11], kolor: '#0d47a1' });
  parkingi.layout['text-field'] = [
    'case',
    ['has', 'p'],
    ['concat', ['coalesce', ['get', 'n'], 'Parking'], ' · płatny'],
    ['coalesce', ['get', 'n'], ''],
  ];
  parkingi.layout['text-radial-offset'] = 1;
  return [
    parkingi,
    napis('punkty_inne_napisy', typ('zrodlo', 'wiata', 'widok'), 14.5, { rozmiar: [10, 11], kolor: '#4e4e4e' }),
    napis('szczyty_4', szczyt(4), 13.5, { rozmiar: [10, 12], ikona: 'peak' }),
    napis('szczyty_3', szczyt(3), 12, { rozmiar: [10.5, 12.5], ikona: 'peak' }),
    napis('przelecze_napisy', typ('przelecz'), 13.5, { rozmiar: [10, 11.5], kolor: '#5d4037', font: 'Noto Sans Italic' }),
    napis('wieze_chatki_napisy', typ('wieza', 'chatka'), 12, { rozmiar: [10, 11.5], kolor: '#5d4037' }),
    napis('szczyty_2', szczyt(2), 10, { rozmiar: [11, 13], ikona: 'peak', font: 'Noto Sans Medium' }),
    napis('schroniska_napisy', typ('schronisko'), 10.5, { rozmiar: [11, 12.5], kolor: '#b71c1c', font: 'Noto Sans Medium' }),
    napis('szczyty_1', szczyt(1), 8, { rozmiar: [12, 14.5], ikona: 'peak', font: 'Noto Sans Medium', kolor: '#2b1a10' }),
  ];
}

/**
 * Szczyty z mapy bazowej (Protomaps, nazwa i wysokość z OSM) poza pobranymi regionami: tam nie ma
 * naszej warstwy punktów, a w Słowenii czy Alpach mapa była bez nazw szczytów (2.12.2026). Pod
 * naszymi napisami: w regionie ten sam szczyt z warstwy punktów wygrywa kolizję, więc nie ma go dwa
 * razy. Protomaps ma szczyty w kafelkach od z11–13 (min_zoom 12–14 zależnie od ważności).
 */
export function szczytyBazy() {
  return {
    id: 'szczyty_baza',
    type: 'symbol',
    source: 'protomaps',
    'source-layer': 'pois',
    minzoom: 11,
    filter: ['all', ['==', ['get', 'kind'], 'peak'], ['has', 'name'], ['>=', ['zoom'], ['-', ['coalesce', ['get', 'min_zoom'], 14], 1]]],
    layout: {
      'icon-image': 'peak',
      'icon-size': 0.8,
      'text-font': ['Noto Sans Regular'],
      'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10.5, 16, 12.5],
      'text-field': [
        'format',
        ['coalesce', ['get', 'name:pl'], pierwszaNazwa],
        {},
        ['case', ['has', 'elevation'], ['concat', '\n', ['to-string', ['round', ['to-number', ['get', 'elevation']]]], ' m'], ''],
        { 'font-scale': 0.85 },
      ],
      'text-variable-anchor': ['top', 'bottom', 'right', 'left'],
      'text-radial-offset': 0.7,
      'text-max-width': 8,
      'text-optional': true,
      'symbol-sort-key': ['-', 0, ['coalesce', ['to-number', ['get', 'elevation']], 0]],
    },
    paint: { 'text-color': '#3e2a1c', ...HALO },
  };
}

// Granica państwa: fioletowa przerywana linia na jasnej, szerokiej wstędze (jak na mapach turystycznych).
function wyrazneGranice(granica) {
  return [
    {
      ...granica,
      id: 'boundaries_country_wstega',
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': '#d59ce6',
        'line-opacity': 0.6,
        'line-width': ['interpolate', ['linear'], ['zoom'], 3, 2, 7, 4, 10, 7, 14, 11],
      },
    },
    {
      ...granica,
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': '#7a2a90',
        'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.9, 7, 1.4, 10, 2, 14, 2.8],
        'line-dasharray': [4, 2],
      },
    },
  ];
}

/**
 * Szczegółowy widok wsi i miast przy dużym powiększeniu (prośba z 4.12.2026, porównanie z Mapy.com):
 * beżowa zabudowa, wyraźne budynki z obrysem, numery domów od z17 i ciemniejsze nazwy ulic.
 * Dane są już w paczkach regionów (Protomaps: budynki, punkty adresowe, landuse residential).
 */
function szczegolyZabudowy(baza) {
  const budynki = baza.find((l) => l.id === 'buildings');
  if (budynki) {
    budynki.paint = {
      'fill-color': '#dccbb5',
      'fill-opacity': ['interpolate', ['linear'], ['zoom'], 13, 0.5, 15, 1],
      'fill-outline-color': '#bba58a',
    };
  }
  const adresy = baza.find((l) => l.id === 'address_label');
  if (adresy) {
    adresy.minzoom = 17;
    adresy.layout['text-size'] = ['interpolate', ['linear'], ['zoom'], 17, 10, 19, 12];
    adresy.paint = { 'text-color': '#6d625a', 'text-halo-color': '#ffffff', 'text-halo-width': 1 };
  }
  for (const id of ['roads_labels_minor', 'roads_labels_major']) {
    const l = baza.find((x) => x.id === id);
    if (l) l.paint = { 'text-color': '#4f4944', 'text-halo-color': '#ffffff', 'text-halo-width': 1.5 };
  }
  return {
    id: 'zabudowa',
    type: 'fill',
    source: 'protomaps',
    'source-layer': 'landuse',
    minzoom: 12,
    filter: ['in', ['get', 'kind'], ['literal', ['residential']]],
    paint: { 'fill-color': '#efe6d8', 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 14, 0.85] },
  };
}

/** Krzyżyki na cmentarzach (wzór „cmentarz_wzor” z własnego sprite'a aplikacji, od 0.0.29). */
function wzorCmentarzy() {
  return {
    id: 'cmentarze_wzor',
    type: 'fill',
    source: 'protomaps',
    'source-layer': 'landuse',
    minzoom: 15,
    filter: ['==', ['get', 'kind'], 'cemetery'],
    paint: { 'fill-pattern': 'cmentarz_wzor' },
  };
}

/**
 * Rodzaje POI Protomaps z własnymi ikonami (sprite aplikacji od 0.0.29: tool/ikony_mapy.py):
 * [rodzaje, ikona, zoom ikony, zoom nazwy (null – bez nazwy)]. Przystanki z ikony Protomaps,
 * ale od z16 zamiast z18 (ważne przy dojściu do szlaku). Starsza aplikacja ikon nie ma,
 * więc rysuje same nazwy.
 */
const POI_MIEJSCOWE = [
  [['place_of_worship'], 'kosciol', 15, 16],
  [['cemetery'], 'cmentarz', 16, null],
  [['wayside_shrine'], 'kapliczka', 16, null],
  [['wayside_cross'], 'krzyz', 17, null],
  [['guest_house', 'hotel', 'hostel', 'motel', 'apartment', 'chalet'], 'nocleg', 16, 17],
  [['pharmacy'], 'apteka', 16, 17],
  [['bus_stop'], 'bus_stop', 16, 17],
];

export function poiMiejscowe() {
  const rodzaj = ['get', 'kind'];
  const ikona = ['match', rodzaj];
  const odZoomu = ['match', rodzaj];
  const nazwaOd = ['match', rodzaj];
  for (const [rodzaje, nazwaIkony, z, zNazwy] of POI_MIEJSCOWE) {
    ikona.push(rodzaje, nazwaIkony);
    odZoomu.push(rodzaje, z);
    nazwaOd.push(rodzaje, zNazwy ?? 99);
  }
  ikona.push('');
  odZoomu.push(99);
  nazwaOd.push(99);
  const nazwaPoi = ['coalesce', ['get', 'name:pl'], ['get', 'name'], ''];
  return {
    id: 'pois_miejscowe',
    type: 'symbol',
    source: 'protomaps',
    'source-layer': 'pois',
    minzoom: 15,
    filter: ['all', ['in', rodzaj, ['literal', POI_MIEJSCOWE.flatMap((p) => p[0])]], ['>=', ['zoom'], odZoomu]],
    layout: {
      'icon-image': ikona,
      'icon-size': ['interpolate', ['linear'], ['zoom'], 15, 0.85, 18, 1.1],
      'text-font': ['Noto Sans Regular'],
      'text-size': 10.5,
      // zoom w text-field tylko w step na samej górze wyrażenia
      'text-field': [
        'step',
        ['zoom'],
        '',
        16,
        ['case', ['<=', nazwaOd, 16], nazwaPoi, ''],
        17,
        ['case', ['<=', nazwaOd, 17], nazwaPoi, ''],
      ],
      'text-variable-anchor': ['top', 'bottom', 'right', 'left'],
      'text-radial-offset': 0.9,
      'text-max-width': 9,
      'text-optional': true,
    },
    paint: { 'text-color': '#5b4b3f', ...HALO },
  };
}

/** Nazwa do pierwszego „ / ” (nazwy wielojęzyczne w OSM: Tyrol Południowy, Karyntia, Friuli). */
const pierwszaNazwa = [
  'let',
  'nazwa',
  ['to-string', ['get', 'name']],
  [
    'let',
    'ukosnik',
    ['index-of', ' / ', ['var', 'nazwa']],
    ['case', ['>', ['var', 'ukosnik'], 0], ['slice', ['var', 'nazwa'], 0, ['var', 'ukosnik']], ['var', 'nazwa']],
  ],
];

export function czytelneMiejscowosci(warstwa) {
  // pismo łacińskie (brak „script”): polska nazwa albo pierwsza z nazw; inne pisma jak w Protomaps
  // (nazwa łacińska i lokalna). Podmiana [get, name] w całym wyrażeniu Protomaps nie działała:
  // MapLibre Native odrzucał je bez komunikatu i nazw nie było wcale.
  warstwa.layout['text-field'] = ['case', ['has', 'script'], warstwa.layout['text-field'], ['coalesce', ['get', 'name:pl'], pierwszaNazwa]];
  // miasta (population_rank od 9, ok. 10 tys. mieszkańców) grubiej
  warstwa.layout['text-font'] = ['case', ['>=', ['get', 'population_rank'], 9], ['literal', ['NotoSans-Medium']], ['literal', ['NotoSans-Regular']]];
  warstwa.paint = { 'text-color': '#262626', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6, 'text-halo-blur': 0.3 };
}

export function zbudujStyl() {
  const baza = layers('protomaps', namedFlavor('light'), { lang: 'pl' });

  // Ścieżki: Protomaps rysuje je prawie białe. Na mapie pieszej mają być widoczne.
  const sciezki = baza.find((l) => l.id === 'roads_other');
  if (sciezki) {
    sciezki.minzoom = 12;
    sciezki.paint = {
      'line-color': ['case', ['==', ['get', 'kind_detail'], 'track'], '#a0784e', '#7a5634'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 12, 0.6, 14, 1.2, 17, 2.5],
      'line-dasharray': [3, 2],
    };
  }

  // Granice państw wyraźnie (prośba z 2.12.2026): w bazie szara linia ~1 px ginęła pod lasem
  // i cieniowaniem. Aplikacja (stylMozaiki w lib/dane/mozaika.dart) robi to samo ze stylem starszych wydań.
  const granica = baza.findIndex((l) => l.id === 'boundaries_country');
  if (granica >= 0) baza.splice(granica, 1, ...wyrazneGranice(baza[granica]));

  // Nazwy miejscowości czytelniej (prośba z 2.12.2026, Tarvisio): ciemniejsze, na białej obwódce,
  // miasta grubszym krojem; z nazw wielojęzycznych tylko pierwsza („Camporosso / Saifnitz /
  // Žabnice / Čamparos” → „Camporosso”).
  const miejscowosci = baza.find((l) => l.id === 'places_locality');
  if (miejscowosci) czytelneMiejscowosci(miejscowosci);

  // Szczyty pokazuje własna warstwa punktów, więc z POI bazy je usuwamy.
  const pois = baza.find((l) => l.id === 'pois');
  if (pois) {
    // przystanki rysuje pois_miejscowe (od z16 zamiast z18)
    pois.filter = ['all', pois.filter, ['!', ['in', ['get', 'kind'], ['literal', ['peak', 'bus_stop']]]]];
    // zaraz nad POI bazy: pod nazwami miejscowości, które wygrywają kolizje
    baza.splice(baza.indexOf(pois) + 1, 0, poiMiejscowe());
  }
  const zabudowa = szczegolyZabudowy(baza);

  // Las wyraźnie odróżniony od polan (prośba z 29.11, porównanie z Mapy.com): tło – teren bez lasu,
  // czyli też polany, których OSM zwykle nie opisuje – prawie białe, las średnio zielony, łąki jasne.
  // Wcześniej (0.0.2) las był jaśniejszy, ale tło szare (#e2dfda) i różnica ginęła pod cieniowaniem.
  // Parki narodowe i rezerwaty bez wypełnienia (tylko granica).
  const TLO = '#f4f2ec';
  const ziemia = baza.find((l) => l.id === 'earth');
  if (ziemia) ziemia.paint['fill-color'] = TLO;
  const tlo = baza.find((l) => l.id === 'background');
  if (tlo) tlo.paint['background-color'] = TLO;
  const zielen = baza.find((l) => l.id === 'landuse_park');
  if (zielen) {
    // zabudowa pod lasem i zielenią, krzyżyki cmentarzy nad nimi (wszystko pod zdjęciem lotniczym w aplikacji)
    baza.splice(baza.indexOf(zielen), 1, zabudowa, zielen, wzorCmentarzy());
    zielen.filter = ['all', ['in', ['get', 'kind'], ['literal', zielen.filter.slice(2)]], ['!', ['in', ['get', 'kind'], ['literal', OBSZARY_CHRONIONE]]]];
    zielen.paint['fill-color'] = [
      'match',
      ['get', 'kind'],
      ['forest', 'wood'],
      '#bddca3',
      'scrub',
      '#d5e8c0',
      ['grassland', 'grass'],
      '#eef4e3',
      ['cemetery', 'park', 'golf_course'],
      '#c4e0c0',
      'glacier',
      '#eeeeee',
      'sand',
      '#ece6d6',
      ['military', 'naval_base', 'airfield'],
      '#d6e1e1',
      '#e2dfda',
    ];
  }
  const granicaParku = {
    id: 'obszary_chronione',
    type: 'line',
    source: 'protomaps',
    'source-layer': 'landuse',
    minzoom: 8,
    filter: ['in', ['get', 'kind'], ['literal', OBSZARY_CHRONIONE]],
    paint: {
      'line-color': '#2e8b3a',
      'line-opacity': 0.7,
      'line-width': ['interpolate', ['linear'], ['zoom'], 8, 0.8, 14, 2],
      'line-dasharray': [4, 2],
    },
  };

  const szlakiObrys = {
    id: 'szlaki_obrys',
    type: 'line',
    source: 'szlaki',
    'source-layer': 'szlaki',
    minzoom: 9,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': ['match', ['get', 'k'], ['white', 'yellow'], '#555555', '#ffffff'],
      'line-opacity': 0.85,
      'line-width': szerokosc(1.4),
      'line-offset': przesuniecie(),
    },
  };
  const szlaki = {
    id: 'szlaki',
    type: 'line',
    source: 'szlaki',
    'source-layer': 'szlaki',
    minzoom: 9,
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': kolorSzlaku(),
      'line-width': szerokosc(),
      'line-offset': przesuniecie(),
    },
  };

  // Szlaki i kropki punktów nad drogami, pod napisami bazy. Napisy punktów na samej górze:
  // wyższe warstwy mają pierwszeństwo przy kolizjach, więc najważniejsze są ostatnie.
  const pierwszyNapis = baza.findIndex((l) => l.type === 'symbol');
  const woda = baza.findIndex((l) => l.id === 'water');
  if (woda < 0 || woda > pierwszyNapis) throw new Error('Brak warstwy water przed napisami w stylu bazowym');
  const warstwy = [
    ...baza.slice(0, woda),
    warstwaCieniowania(),
    ...warstwyPoziomic(),
    ...baza.slice(woda, pierwszyNapis),
    granicaParku,
    szlakiObrys,
    szlaki,
    ...warstwyKropekPunktow(),
    warstwaOpisowPoziomic(),
    ...baza.slice(pierwszyNapis),
    szczytyBazy(),
    ...warstwyNapisowPunktow(),
  ];

  return {
    version: 8,
    name: 'MapyChodzone',
    metadata: { 'mapychodzone:format': FORMAT_STYLU },
    glyphs: '{GLIFY}/{fontstack}/{range}.pbf',
    sprite: '{SPRITE}/light',
    sources: {
      protomaps: {
        type: 'vector',
        url: 'pmtiles://{PACZKA}',
        attribution: `${OSM} · <a href="https://protomaps.com">Protomaps</a>`,
      },
      szlaki: { type: 'vector', url: 'pmtiles://{SZLAKI}', attribution: OSM },
      punkty: { type: 'geojson', data: '{PUNKTY}', attribution: OSM },
      poziomice: { type: 'vector', url: 'pmtiles://{POZIOMICE}', attribution: COPERNICUS },
      teren: { type: 'raster-dem', url: 'pmtiles://{TEREN}', encoding: 'terrarium', tileSize: 256, attribution: COPERNICUS },
    },
    layers: warstwy,
  };
}

// Nazwy fontów bez spacji: na telefonie glify leżą w katalogach {GLIFY}/<font>/<zakres>.pbf
// i są czytane przez file://, gdzie spacje w ścieżce wymagałyby kodowania adresu.
export const FONTY = {
  'Noto Sans Regular': 'NotoSans-Regular',
  'Noto Sans Medium': 'NotoSans-Medium',
  'Noto Sans Italic': 'NotoSans-Italic',
};

export function stylJson() {
  let json = JSON.stringify(zbudujStyl());
  for (const [z, na] of Object.entries(FONTY)) json = json.replaceAll(`"${z}"`, `"${na}"`);
  return json;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const wyjscie = resolve(process.argv[2] || 'build/styl.json');
  mkdirSync(dirname(wyjscie), { recursive: true });
  const json = stylJson();
  writeFileSync(wyjscie, json);
  console.log(`Styl: ${JSON.parse(json).layers.length} warstw → ${wyjscie}`);
}
