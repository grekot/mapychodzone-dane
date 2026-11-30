#!/bin/bash
# Punkty wszystkich regionów od nowa (pole „o” z nazwą oryginalną).
cd /c/TMP/My_GIT/mapychodzone-dane
for R in $(node -e "console.log(require('./regiony.json').regiony.map(r=>r.id).join(' '))"); do
  for k in 1 2 3; do node narzedzia/punkty.mjs $R build/$R-punkty.geojson && break; echo "punkty $R: ponowna próba $k"; sleep 60; done
done
echo KONIEC
