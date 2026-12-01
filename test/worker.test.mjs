import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import worker, { PROJEKT, sprawdzToken, ustawZrodloKluczy } from '../worker/src/index.js';

const b64url = (b) => Buffer.from(b).toString('base64url');
let para, obca;

async function token(dane, { kid = 'k1', klucz = para.privateKey } = {}) {
  const s = Math.floor(Date.now() / 1000);
  const p = {
    iss: `https://securetoken.google.com/${PROJEKT}`,
    aud: PROJEKT,
    sub: 'uid-1',
    iat: s - 10,
    auth_time: s - 100,
    exp: s + 3600,
    ...dane,
  };
  const h = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const t = b64url(JSON.stringify(p));
  const podpis = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', klucz, new TextEncoder().encode(`${h}.${t}`));
  return `${h}.${t}.${b64url(new Uint8Array(podpis))}`;
}

const ALG = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };

before(async () => {
  para = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  obca = await crypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', para.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  ustawZrodloKluczy(async () => ({ jwk: [jwk], maxAge: 3600 }));
});

/** Udawany bucket R2: jeden plik „a.pmtiles” z bajtami 0…99. */
const DANE = new Uint8Array(100).map((_, i) => i);
const env = {
  odczyty: 0,
  DANE: {
    async head(k) {
      return k === 'a.pmtiles' ? obiekt(null) : null;
    },
    async get(k, { range }) {
      env.odczyty++;
      if (k !== 'a.pmtiles') return null;
      const m = /bytes=(\d+)-(\d+)/.exec(range?.get('Range') ?? '');
      const r = m ? { offset: +m[1], length: +m[2] - +m[1] + 1 } : undefined;
      return obiekt(r);
    },
  },
};
function obiekt(r) {
  return {
    size: DANE.length,
    httpEtag: '"e1"',
    range: r,
    body: r ? DANE.slice(r.offset, r.offset + r.length) : DANE,
    writeHttpMetadata(h) {
      h.set('Content-Type', 'application/octet-stream');
    },
  };
}
const zapytanie = (naglowki = {}, metoda = 'GET', plik = 'a.pmtiles') =>
  worker.fetch(new Request(`https://w.example/${plik}`, { method: metoda, headers: naglowki }), env);

test('token Firebase: ważny przechodzi, zły odbiorca, wydawca, termin albo podpis – nie', async () => {
  assert.equal(await sprawdzToken(await token({})), 'uid-1');
  assert.equal(await sprawdzToken(await token({ aud: 'inny-projekt' })), null);
  assert.equal(await sprawdzToken(await token({ iss: 'https://securetoken.google.com/inny' })), null);
  assert.equal(await sprawdzToken(await token({ exp: Math.floor(Date.now() / 1000) - 1 })), null);
  assert.equal(await sprawdzToken(await token({}, { klucz: obca.privateKey })), null, 'podpis innym kluczem');
  assert.equal(await sprawdzToken(await token({}, { kid: 'nieznany' })), null);
  assert.equal(await sprawdzToken('a.b.c'), null);
  assert.equal(await sprawdzToken(undefined), null);
});

test('bez tokenu 401 i żadnego odczytu z R2', async () => {
  const przed = env.odczyty;
  const o = await zapytanie({ Origin: 'https://mapychodzone.web.app', Range: 'bytes=0-9' });
  assert.equal(o.status, 401);
  assert.equal(o.headers.get('access-control-allow-origin'), 'https://mapychodzone.web.app');
  assert.equal((await zapytanie({ Authorization: 'Bearer zly.token.xyz' })).status, 401);
  assert.equal(env.odczyty, przed);
});

test('z tokenem: kawałek pliku (206), cały plik, HEAD, brak pliku', async () => {
  const t = await token({});
  const o = await zapytanie({ Authorization: `Bearer ${t}`, Range: 'bytes=10-19', Origin: 'http://localhost:8090' });
  assert.equal(o.status, 206);
  assert.equal(o.headers.get('content-range'), 'bytes 10-19/100');
  assert.deepEqual([...new Uint8Array(await o.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.equal(o.headers.get('access-control-allow-origin'), 'http://localhost:8090');
  const caly = await zapytanie({ Authorization: `Bearer ${t}` });
  assert.equal(caly.status, 200);
  assert.equal((await caly.arrayBuffer()).byteLength, 100);
  const h = await zapytanie({ Authorization: `Bearer ${t}` }, 'HEAD');
  assert.equal(h.status, 200);
  assert.equal(h.headers.get('content-length'), '100');
  assert.equal((await zapytanie({ Authorization: `Bearer ${t}` }, 'GET', 'b.pmtiles')).status, 404);
  assert.equal((await zapytanie({ Authorization: `Bearer ${t}` }, 'GET', '..%2Fx')).status, 404);
});

test('CORS: zapytanie wstępne bez tokenu, obca strona bez nagłówków CORS', async () => {
  const o = await zapytanie({ Origin: 'https://mapychodzone.web.app', 'Access-Control-Request-Headers': 'authorization,range' }, 'OPTIONS');
  assert.equal(o.status, 204);
  assert.match(o.headers.get('access-control-allow-headers'), /authorization/);
  const obcaStrona = await zapytanie({ Origin: 'https://zla-strona.example' }, 'OPTIONS');
  assert.equal(obcaStrona.headers.get('access-control-allow-origin'), null);
});

test('DOZWOLENI zawęża dostęp do wybranych kont', async () => {
  const t = await token({ sub: 'uid-2' });
  const o = await worker.fetch(
    new Request('https://w.example/a.pmtiles', { headers: { Authorization: `Bearer ${t}` } }),
    { ...env, DOZWOLENI: 'uid-1, uid-3' },
  );
  assert.equal(o.status, 403);
});

test('protomaps: mapa bazowa z API z kluczem Workera, tylko dla zalogowanych', async () => {
  const pytania = [];
  const prawdziwy = globalThis.fetch;
  globalThis.fetch = async (url, opcje) => {
    pytania.push(String(url));
    if (String(url).includes('/0/0/0.mvt')) return new Response(null, { status: 404 });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
  };
  try {
    const kafel = (sciezka, naglowki, e = { ...env, PROTOMAPS_KLUCZ: 'tajny' }) =>
      worker.fetch(new Request(`https://w.example/${sciezka}`, { headers: naglowki }), e);
    assert.equal((await kafel('protomaps/14/9086/5555.mvt', {})).status, 401);
    assert.equal(pytania.length, 0, 'bez tokenu nie pyta Protomaps');
    const t = { Authorization: `Bearer ${await token({})}`, Origin: 'https://mapychodzone.web.app' };
    const o = await kafel('protomaps/14/9086/5555.mvt', t);
    assert.equal(o.status, 200);
    assert.deepEqual([...new Uint8Array(await o.arrayBuffer())], [1, 2, 3]);
    assert.equal(o.headers.get('access-control-allow-origin'), 'https://mapychodzone.web.app');
    assert.equal(pytania.at(-1), 'https://api.protomaps.com/tiles/v4/14/9086/5555.mvt?key=tajny');
    assert.equal((await kafel('protomaps/0/0/0.mvt', t)).status, 204, 'brak kafelka w API');
    assert.equal((await kafel('protomaps/16/1/1.mvt', t)).status, 404, 'powyżej z15');
    assert.equal((await kafel('protomaps/2/4/1.mvt', t)).status, 404, 'x poza siatką');
    assert.equal((await kafel('protomaps/1/1/a.mvt', t)).status, 404);
    assert.equal((await kafel('protomaps/1/1/1.mvt', t, env)).status, 503, 'bez klucza');
  } finally {
    globalThis.fetch = prawdziwy;
  }
});
