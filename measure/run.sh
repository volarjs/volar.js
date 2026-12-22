V="3.1.5 3.2.0 3.3.0 3.3.3 3.4.0 3.4.1 3.4.2 3.4.3 3.4.4"
for v in $V; do
  (mkdir -p i/$v && cd i/$v && echo '{}' > package.json && npm i --silent --no-audit --no-fund vue-tsc@$v typescript@5.9.3 vue@3.5.18 && node ../../gen.mjs "$PWD/fx") || echo "NOINSTALL $v"
done
for r in 1 2 3; do for v in $V; do
  [ -d i/$v/node_modules/vue-tsc ] || continue
  o=$(cd i/$v && node node_modules/vue-tsc/bin/vue-tsc.js -p fx --extendedDiagnostics || true)
  echo "MEASURE $v $(echo "$o" | grep -E '^(Types|Instantiations|Memory used|Program time|Check time|Emit time|Total time|Lines of TypeScript|Parse time)' | sed -E 's/: +/=/' | tr '\n' ' ') errors=$(echo "$o" | grep -c 'error TS')"
done; done
