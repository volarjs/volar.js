// Self and inclusive time of a .cpuprofile, by function and by package.
import { readdirSync, readFileSync } from 'node:fs';
const [dir, label] = process.argv.slice(2);
const p = JSON.parse(readFileSync(dir + '/' + readdirSync(dir).find(f => f.endsWith('.cpuprofile')), 'utf8'));
const nodes = new Map(p.nodes.map(n => [n.id, n]));
const self = new Map();
p.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + p.timeDeltas[i] / 1000));
const short = n => { const u = n.callFrame.url.replace(/^.*node_modules\//, '').replace(/^file:\/\//, ''); return `${n.callFrame.functionName || '(anon)'} ${u}:${n.callFrame.lineNumber + 1}`; };
const pkg = n => { const m = /node_modules\/((?:@[^/]+\/)?[^/]+)(?!.*node_modules)/.exec(n.callFrame.url); return m ? m[1] : n.callFrame.url ? 'other' : n.callFrame.functionName; };
const bySelf = new Map(), byPkg = new Map(), incl = new Map();
const add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
const root = p.nodes[0];
(function walk(n, seen) {
  const k = short(n), s = self.get(n.id) ?? 0;
  add(bySelf, k, s); add(byPkg, pkg(n), s);
  let t = s; const inner = seen.has(k) ? seen : new Set(seen).add(k);
  for (const c of n.children ?? []) t += walk(nodes.get(c), inner);
  if (!seen.has(k)) add(incl, k, t);
  return t;
})(root, new Set());
const top = (m, n, f = () => true) => [...m].filter(([k]) => f(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `PROF ${label} ${v.toFixed(0).padStart(6)} ms ${k}`).join('\n');
console.log(`PROF ${label} == by package\n` + top(byPkg, 14));
console.log(`PROF ${label} == inclusive, @vue and @volar\n` + top(incl, 45, k => /@vue|@volar/.test(k)));
console.log(`PROF ${label} == self, not typescript\n` + top(bySelf, 25, k => !/^\S+ typescript\//.test(k)));
console.log(`PROF ${label} == inclusive, typescript\n` + top(incl, 40, k => /^\S+ typescript\//.test(k)));
