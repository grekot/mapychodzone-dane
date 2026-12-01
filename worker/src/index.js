// Cloudflare Worker przed bucketem R2 z danymi map: dane czyta tylko zalogowany użytkownik.
//
// Bucket nie ma publicznego adresu. Strona i telefon pytają Workera z nagłówkiem
// `Authorization: Bearer <token Firebase>` (ID token z logowania w aplikacji, projekt zakupy-8ec54).
// Worker sprawdza podpis tokenu (klucze Google), wydawcę, odbiorcę i ważność; bez ważnego tokenu
// odpowiada 401 i nie dotyka R2 (żadnych operacji, za które płaci się w R2).
// Opcjonalnie zmienna DOZWOLENI (uid po przecinku) zawęża dostęp do wybranych kont.
//
// Odczyt obsługuje Range (PMTiles czyta archiwa kawałkami), HEAD i warunki ETag. CORS dla strony.
//
// /protomaps/{z}/{x}/{y}.mvt: mapa bazowa poza regionami (tryb online) z API Protomaps. Klucz API
// jest sekretem Workera (PROTOMAPS_KLUCZ, `npx wrangler secret put PROTOMAPS_KLUCZ`), więc nie trafia
// do aplikacji; kafelki dostaje tylko zalogowany, a Cloudflare trzyma je w pamięci podręcznej.

export const PROJEKT = 'zakupy-8ec54';
const KLUCZE_GOOGLE = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
export const STRONY = ['https://mapychodzone.web.app', 'https://mapychodzone.firebaseapp.com', 'http://localhost:8090'];

// --- klucze publiczne Google (JWK), w pamięci Workera do czasu z Cache-Control ---

let klucze = null; // { waznosc: ms, mapa: Map<kid, CryptoKey> }
let pobieranieKluczy = null;

/** Podmiana źródła kluczy (testy). */
let zrodloKluczy = async () => {
  const odp = await fetch(KLUCZE_GOOGLE);
  if (!odp.ok) throw new Error(`klucze Google: HTTP ${odp.status}`);
  const maxAge = +(/max-age=(\d+)/.exec(odp.headers.get('cache-control') ?? '')?.[1] ?? 3600);
  return { jwk: (await odp.json()).keys, maxAge };
};
export function ustawZrodloKluczy(f) {
  zrodloKluczy = f;
  klucze = null;
  pobieranieKluczy = null;
  zweryfikowane.clear();
}

async function kluczDla(kid, teraz) {
  if (!klucze || klucze.waznosc < teraz || !klucze.mapa.has(kid)) {
    pobieranieKluczy ??= (async () => {
      const { jwk, maxAge } = await zrodloKluczy();
      const mapa = new Map();
      for (const k of jwk) {
        mapa.set(
          k.kid,
          await crypto.subtle.importKey('jwk', k, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']),
        );
      }
      klucze = { waznosc: teraz + maxAge * 1000, mapa };
    })().finally(() => (pobieranieKluczy = null));
    await pobieranieKluczy;
  }
  return klucze.mapa.get(kid) ?? null;
}

// --- token Firebase (JWT RS256) ---

function zBase64Url(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
const zJson = (s) => JSON.parse(new TextDecoder().decode(zBase64Url(s)));

/** Zweryfikowane tokeny: token → koniec ważności (ms), żeby nie liczyć RSA przy każdym kafelku. */
const zweryfikowane = new Map();

/**
 * Uid użytkownika z ważnego tokenu Firebase albo null.
 * Wymagania jak w dokumentacji Firebase (weryfikacja ID tokenu bez Admin SDK).
 */
export async function sprawdzToken(token, teraz = Date.now()) {
  if (!token) return null;
  const zapamietany = zweryfikowane.get(token);
  if (zapamietany && zapamietany.koniec > teraz) return zapamietany.uid;
  try {
    const [h, p, podpis] = token.split('.');
    if (!h || !p || !podpis) return null;
    const naglowek = zJson(h), dane = zJson(p);
    if (naglowek.alg !== 'RS256' || !naglowek.kid) return null;
    const s = teraz / 1000;
    if (dane.aud !== PROJEKT || dane.iss !== `https://securetoken.google.com/${PROJEKT}`) return null;
    if (typeof dane.sub !== 'string' || !dane.sub || dane.sub.length > 128) return null;
    // 5 min tolerancji na różnicę zegarów
    if (!(dane.exp > s) || !(dane.iat <= s + 300) || !(dane.auth_time <= s + 300)) return null;
    const klucz = await kluczDla(naglowek.kid, teraz);
    if (!klucz) return null;
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      klucz,
      zBase64Url(podpis),
      new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) return null;
    if (zweryfikowane.size > 500) zweryfikowane.clear();
    zweryfikowane.set(token, { uid: dane.sub, koniec: dane.exp * 1000 });
    return dane.sub;
  } catch {
    return null;
  }
}

// --- odpowiedzi ---

function naglowkiCors(origin) {
  if (!origin || !STRONY.includes(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, range, if-match, if-none-match',
    'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Range, Accept-Ranges',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

const API_PROTOMAPS = 'https://api.protomaps.com/tiles/v4';
const ZOOM_PROTOMAPS = 15;

/** Kafelek mapy bazowej z API Protomaps (z/x/y już sprawdzone przez wywołującego). */
async function protomaps(sciezka, env, cors, metoda) {
  const m = /^protomaps\/(\d{1,2})\/(\d{1,6})\/(\d{1,6})\.mvt$/.exec(sciezka);
  const [z, x, y] = m ? [+m[1], +m[2], +m[3]] : [];
  if (!m || z > ZOOM_PROTOMAPS || x >= 2 ** z || y >= 2 ** z) return odpowiedz(404, 'Nie ma takiego kafelka', cors);
  if (!env.PROTOMAPS_KLUCZ) return odpowiedz(503, 'Brak klucza Protomaps w Workerze', cors);
  const odp = await fetch(`${API_PROTOMAPS}/${z}/${x}/${y}.mvt?key=${encodeURIComponent(env.PROTOMAPS_KLUCZ)}`, {
    // ten sam kafelek dla wszystkich: pamięć podręczna Cloudflare na tydzień
    cf: { cacheEverything: true, cacheTtl: 7 * 86400 },
  });
  const h = new Headers(cors);
  h.set('Content-Type', 'application/x-protobuf');
  h.set('Cache-Control', 'private, max-age=86400');
  // pusty kafelek (morze, brak danych) to nie błąd
  if (odp.status === 404 || odp.status === 204) return new Response(null, { status: 204, headers: h });
  if (!odp.ok) return odpowiedz(502, `Protomaps: HTTP ${odp.status}`, cors);
  return new Response(metoda === 'HEAD' ? null : odp.body, { status: 200, headers: h });
}

function odpowiedz(status, tekst, cors, dodatkowe = {}) {
  return new Response(tekst, { status, headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8', ...dodatkowe } });
}

export default {
  async fetch(request, env) {
    const cors = naglowkiCors(request.headers.get('Origin'));
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET' && request.method !== 'HEAD') return odpowiedz(405, 'Tylko GET i HEAD', cors);

    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
    const uid = await sprawdzToken(token);
    if (!uid) return odpowiedz(401, 'Zaloguj się w MapyChodzone', cors, { 'WWW-Authenticate': 'Bearer' });
    const dozwoleni = (env.DOZWOLENI ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (dozwoleni.length && !dozwoleni.includes(uid)) return odpowiedz(403, 'To konto nie ma dostępu do map', cors);

    const klucz = decodeURIComponent(new URL(request.url).pathname.slice(1));
    if (klucz.startsWith('protomaps/')) return protomaps(klucz, env, cors, request.method);
    if (!klucz || klucz.includes('..') || klucz.includes('/')) return odpowiedz(404, 'Nie ma takiego pliku', cors);

    const h = new Headers(cors);
    if (request.method === 'HEAD') {
      const o = await env.DANE.head(klucz);
      if (!o) return odpowiedz(404, 'Nie ma takiego pliku', cors);
      o.writeHttpMetadata(h);
      h.set('ETag', o.httpEtag);
      h.set('Content-Length', String(o.size));
      h.set('Accept-Ranges', 'bytes');
      return new Response(null, { status: 200, headers: h });
    }

    const zakres = request.headers.has('Range');
    const o = await env.DANE.get(klucz, { range: request.headers, onlyIf: request.headers });
    if (!o) return odpowiedz(404, 'Nie ma takiego pliku', cors);
    o.writeHttpMetadata(h);
    h.set('ETag', o.httpEtag);
    h.set('Accept-Ranges', 'bytes');
    // obiekt bez treści: warunek If-Match / If-None-Match nie przeszedł
    if (!('body' in o) || !o.body) return new Response(null, { status: request.headers.has('If-None-Match') ? 304 : 412, headers: h });
    if (zakres && o.range) {
      const r = o.range;
      const od = 'suffix' in r && r.suffix != null ? o.size - r.suffix : (r.offset ?? 0);
      const dl = 'suffix' in r && r.suffix != null ? r.suffix : (r.length ?? o.size - od);
      h.set('Content-Range', `bytes ${od}-${od + dl - 1}/${o.size}`);
      h.set('Content-Length', String(dl));
      return new Response(o.body, { status: 206, headers: h });
    }
    h.set('Content-Length', String(o.size));
    return new Response(o.body, { status: 200, headers: h });
  },
};
