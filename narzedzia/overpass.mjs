// Zapytanie do Overpass API z kilkoma serwerami i ponawianiem (serwery bywają przeciążone).

const SERWERY = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

export async function zapytajOverpass(zapytanie, { proby = 3 } = {}) {
  let ostatniBlad;
  for (let proba = 0; proba < proby; proba++) {
    for (const url of SERWERY) {
      try {
        process.stderr.write(`Overpass: ${url} (próba ${proba + 1})\n`);
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'mapychodzone-dane/0.1' },
          body: 'data=' + encodeURIComponent(zapytanie),
          signal: AbortSignal.timeout(330_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (json.remark && /runtime error|timed out/i.test(json.remark)) throw new Error(json.remark);
        return json;
      } catch (e) {
        ostatniBlad = e;
        process.stderr.write(`  błąd: ${e.message}\n`);
      }
    }
    await new Promise((r) => setTimeout(r, 15_000 * (proba + 1)));
  }
  throw ostatniBlad;
}
