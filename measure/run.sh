inst() { mkdir -p i/$1 && (cd i/$1 && echo '{}' > package.json; npm i --silent --no-audit --no-fund vue-tsc@$1 typescript@5.9.3 vue@3.5.18; node ../../gen.mjs "$PWD/fx"); }
V="3.3.3 3.3.4 3.3.5 3.3.6 3.3.7 3.3.8 3.3.9 3.3.10 3.3.11 3.3.12 3.3.13 3.3.14"
for v in $V; do inst $v & done; wait
for r in 1 2; do for v in $V; do
  o=$(cd i/$v && node node_modules/vue-tsc/bin/vue-tsc.js -p fx --extendedDiagnostics 2>&1 || true)
  echo "MEASURE $v $(echo "$o" | grep -E '^(Types|Instantiations|Memory used|Program time|Check time|Emit time|Total time)' | sed -E 's/: +/=/' | tr '\n' ' ') errors=$(echo "$o" | grep -c 'error TS')"
done; done
for v in 3.3.3 3.3.14; do (cd i/$v && node --cpu-prof --cpu-prof-dir=prof node_modules/vue-tsc/bin/vue-tsc.js -p fx > /dev/null; node ../../prof.mjs prof $v); done
