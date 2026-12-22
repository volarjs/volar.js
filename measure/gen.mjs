// 150 Vue components, the fixture of the unplugin-dts measurement.
import { mkdirSync, writeFileSync } from 'node:fs';
const dir = process.argv[2];
mkdirSync(dir + '/src', { recursive: true });
writeFileSync(dir + '/package.json', '{"type":"module"}');
writeFileSync(dir + '/tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ESNext', module: 'ESNext', moduleResolution: 'bundler', strict: true, types: [], declaration: true, emitDeclarationOnly: true, outDir: 'out' }, include: ['src'] }));
for (let i = 0; i < 150; i++) {
  let t = `<script setup lang="ts">\n${i ? `import C from './C${i - 1}.vue';\n` : ''}const props = defineProps<{ a${i}: string; list: { id: number; name: string }[] }>();\nconst emit = defineEmits<{ change: [value: number] }>();\ndefineSlots<{ default(props: { x: number }): any }>();\n`;
  for (let j = 0; j < 15; j++) t += `const f${j} = (x: number) => props.list.filter(y => y.id > x + ${j}).map(y => ({ ...y, n: ${j} }));\n`;
  t += '</script>\n<template>\n';
  for (let j = 0; j < 15; j++) t += `  <div v-for="item of f${j}(1)" :key="item.id" @click="emit('change', item.n)">{{ item.name }}</div>\n`;
  if (i) t += `  <C a${i - 1}="x" :list="[]" />\n`;
  writeFileSync(`${dir}/src/C${i}.vue`, t + '</template>\n');
}
