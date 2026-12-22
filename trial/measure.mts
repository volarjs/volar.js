// Time and memory of the Vue processor: one build, then 60 edits as in watch mode.
import { mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
const project = process.argv[2], dir = '/tmp/fx-dts', N = 400;
if (!existsSync(dir)) {
  mkdirSync(dir + '/src', { recursive: true });
  symlinkSync(join(project, 'playground/vue-vite/node_modules'), dir + '/node_modules');
  writeFileSync(dir + '/package.json', '{"type":"module"}');
  writeFileSync(dir + '/tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ESNext', module: 'ESNext', moduleResolution: 'bundler', strict: true, types: [] }, include: ['src'] }));
  for (let i = 0; i < N; i++) {
    let t = `<script setup lang="ts">\n${i ? `import C from './C${i - 1}.vue';\n` : ''}const props = defineProps<{ a${i}: string; list: { id: number; name: string }[] }>();\nconst emit = defineEmits<{ change: [value: number] }>();\ndefineSlots<{ default(props: { x: number }): any }>();\n`;
    for (let j = 0; j < 15; j++) t += `const f${j} = (x: number) => props.list.filter(y => y.id > x + ${j}).map(y => ({ ...y, n: ${j} }));\n`;
    t += '</script>\n<template>\n';
    for (let j = 0; j < 15; j++) t += `  <div v-for="item of f${j}(1)" :key="item.id" @click="emit('change', item.n)">{{ item.name }}</div>\n`;
    if (i) t += `  <C a${i - 1}="x" :list="[]" />\n`;
    writeFileSync(`${dir}/src/C${i}.vue`, t + '</template>\n');
  }
}
const { Runtime, rebuildRuntimeProgram } = await import(join(project, 'packages/unplugin-dts/src/core/runtime.ts'));
const t = performance.now();
const runtime = await Runtime.toInstance({ processor: 'vue', root: dir, tsconfigPath: 'tsconfig.json', outDirs: '/tmp/fx-dts-out' });
await runtime.emitOutput();
const build = performance.now() - t;
const file = dir + '/src/C200.vue', text = readFileSync(file, 'utf8');
const heap = () => { (globalThis as any).gc(); return Math.round(process.memoryUsage().heapUsed / 1e6); };
const before = heap(), edits: number[] = [];
for (let i = 0; i < 60; i++) {
  writeFileSync(file, text.replace('<script setup lang="ts">\n', `<script setup lang="ts">\ndefineExpose({ e${i}: 1 });\n`));
  const q = performance.now();
  rebuildRuntimeProgram(runtime, { fileName: file, event: 'update' });
  await runtime.emitOutput();
  edits.push(performance.now() - q);
}
writeFileSync(file, text);
edits.sort((a, b) => a - b);
const peak = Math.round(Number(/VmHWM:\s+(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))![1]) / 1024);
console.log(`MEASURE ${basename(project)}: build ${Math.round(build)} ms, edit ${Math.round(edits[30])} ms (median of 60), heap ${before} -> ${heap()} MB after 60 edits, peak ${peak} MB, errors ${runtime.getDiagnostics().length}`);
