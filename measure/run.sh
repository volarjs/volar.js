inst() { # label, vue-tsc, override of @volar/typescript and language-core
  mkdir -p i/$1 && (cd i/$1 && if [ -n "$3" ]; then echo "{\"overrides\":{\"@volar/typescript\":\"$3\",\"@volar/language-core\":\"$3\",\"@volar/source-map\":\"$3\"}}" > package.json; else echo '{}' > package.json; fi
  npm i --silent --no-audit --no-fund vue-tsc@$2 typescript@5.9.3 vue@3.5.18; node ../../gen.mjs "$PWD/fx"; echo "INSTALLED $1 $(find node_modules -path '*@volar/typescript/package.json' | xargs grep -h '"version"' | tr -d '\n')")
}
inst a-3.3.14 3.3.14 & inst b-3.3.14-volar35 3.3.14 2.4.35 & inst c-3.4.4 3.4.4 & inst d-3.4.4-volar30 3.4.4 2.4.30 & wait
V="a-3.3.14 b-3.3.14-volar35 c-3.4.4 d-3.4.4-volar30"
for r in 1 2 3; do for v in $V; do
  o=$(cd i/$v && node node_modules/vue-tsc/bin/vue-tsc.js -p fx --extendedDiagnostics 2>&1 || true)
  echo "MEASURE $v $(echo "$o" | grep -E '^(Types|Instantiations|Memory used|Program time|Check time|Emit time|Total time|Parse time)' | sed -E 's/: +/=/' | tr '\n' ' ') errors=$(echo "$o" | grep -c 'error TS') $(echo "$o" | grep -m1 -E 'Error:')"
done; done
for v in a-3.3.14 c-3.4.4; do (cd i/$v && node --cpu-prof --cpu-prof-dir=prof node_modules/vue-tsc/bin/vue-tsc.js -p fx > /dev/null; node ../../prof.mjs prof $v); done
