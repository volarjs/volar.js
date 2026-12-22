inst() { mkdir -p i/$1 && (cd i/$1 && echo '{}' > package.json; npm i --silent --no-audit --no-fund vue-tsc@$2 typescript@5.9.3 vue@3.5.18); }
inst 3.3.11 3.3.11 & inst old 3.4.4 & inst new 3.4.4 &
for p in element-plus/element-plus misskey-dev/misskey elk-zone/elk halo-dev/halo nuxt/ui; do git clone -q --depth 1 https://github.com/$p repos/$(basename $p) & done; wait
for v in old new; do python3 patch.py i/$v/node_modules/@vue/language-core/lib/plugins/vue-tsx.js $v; done
for p in repos/*; do for v in 3.3.11 old new old new; do node --expose-gc codegen.mjs "$PWD/i/$v" "$PWD/$p" "$(basename $p) $v" 2>&1 | grep -E "MEASURE|Error" | head -3; done; done
node gen.mjs "$PWD/i/old/fx"; node gen.mjs "$PWD/i/new/fx"
for r in 1 2 3; do for v in old new; do o=$(cd i/$v && node node_modules/vue-tsc/bin/vue-tsc.js -p fx --extendedDiagnostics 2>&1); echo "MEASURE vue-tsc $v $(echo "$o" | grep -E '^(Memory used|Program time|Check time|Total time)' | sed -E 's/: +/=/' | tr '\n' ' ')"; done; done
