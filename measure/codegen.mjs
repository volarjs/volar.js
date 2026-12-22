// The time to generate the code of all .vue files of a project, and how many of them need the second pass.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const [install, project, label] = process.argv.slice(2);
const require = createRequire(join(install, 'node_modules/vue-tsc/package.json'));
const core = require('@vue/language-core'), ts = require('typescript');
const files = readdirSync(project, { recursive: true }).filter(f => f.endsWith('.vue') && !f.includes('node_modules')).map(f => join(project, f));
const texts = files.map(f => readFileSync(f, 'utf8'));
const options = core.getDefaultCompilerOptions();
let n = 0;
// Another folder in each run: @vue/language-core keeps what it made of a file name.
function run() {
  const folder = `/run${n++}`;
  const plugin = core.createVueLanguagePlugin(ts, {}, options, id => id);
  const hash = createHash('sha1'); let kept = [];
  globalThis.__second = 0;
  gc(); const m = process.memoryUsage().heapUsed, t = performance.now();
  files.forEach((f, i) => {
    const code = plugin.createVirtualCode(folder + f, 'vue', ts.ScriptSnapshot.fromString(texts[i]), { getAssociatedScript() {} });
    for (const c of core.forEachEmbeddedCode(code)) c.id.startsWith('script_') && hash.update((c.snapshot.getText(0, c.snapshot.getLength()) + JSON.stringify(c.mappings.map(m => [m.sourceOffsets, m.lengths, m.data]))).replace(/reference types="[^"]*"/g, ''));
    kept.push(code);
  });
  const time = performance.now() - t; gc();
  const heap = (process.memoryUsage().heapUsed - m) / 1e6;
  return { time, second: globalThis.__second, count: kept.length, heap, hash: hash.digest('hex').slice(0, 10) };
}
const cold = run(); const r = [run(), run(), run()].sort((a, b) => a.time - b.time)[1];
console.log(`MEASURE ${label} files=${files.length} secondPass=${r.second} cold=${cold.time.toFixed(0)}ms median=${r.time.toFixed(0)}ms heap=${r.heap.toFixed(0)}MB output=${r.hash}`);
