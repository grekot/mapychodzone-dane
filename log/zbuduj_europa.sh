#!/bin/bash
# Budowa regionów spoza Polski (grupa != Polska: na razie Słowacja i Czechy). Wznawialna: pomija pliki, które już są.
set -u
cd /c/TMP/My_GIT/mapychodzone-dane
PM=/c/TMP/mapy-pobrane/go-pmtiles/pmtiles.exe
export PMTILES=$PM
DEM=C:/TMP/mapy-pobrane/dem
# najpierw nietypowe (zachodnie długości, daleka północ, morze), potem reszta
PIERWSZE=""
RESZTA=$(node -e "console.log(require('./regiony.json').regiony.filter(r=>r.grupa!=='Polska').map(r=>r.id).filter(i=>!'$PIERWSZE'.split(' ').includes(i)).join(' '))")
proba() { for k in 1 2 3; do "$@" && return 0; echo "  ponowna próba $k: $*"; sleep 90; done; echo "  BŁĄD: $*"; return 1; }
for REGION in $PIERWSZE $RESZTA; do
  BBOX=$(node -e "const r=require('./regiony.json').regiony.find(r=>r.id==='$REGION');console.log(r.bbox.join(','))")
  echo "=== $REGION $BBOX $(date +%T)"
  [ -s build/$REGION.pmtiles ] || { proba "$PM" extract https://build.protomaps.com/20261127.pmtiles build/$REGION.tmp.pmtiles --bbox=$BBOX --download-threads=4 && mv build/$REGION.tmp.pmtiles build/$REGION.pmtiles; }
  [ -s build/$REGION-szlaki.geojson ] || proba node narzedzia/szlaki.mjs $REGION build/$REGION-szlaki.geojson
  [ -s build/$REGION-szlaki.pmtiles ] || node narzedzia/szlaki_kafelki.mjs $REGION
  [ -s build/$REGION-punkty.geojson ] || proba node narzedzia/punkty.mjs $REGION build/$REGION-punkty.geojson
  [ -s build/$REGION-przeszkody.geojson ] || proba node narzedzia/przeszkody.mjs $REGION build/$REGION-przeszkody.geojson
  [ -s build/$REGION-poziomice.pmtiles ] || proba node narzedzia/poziomice.mjs $REGION --dem $DEM
  [ -s build/$REGION-teren.pmtiles ] || proba node narzedzia/teren.mjs $REGION --dem $DEM
  du -ch build/$REGION.pmtiles build/$REGION-* 2>/dev/null | tail -1
done
echo "=== KONIEC $(date +%T)"
