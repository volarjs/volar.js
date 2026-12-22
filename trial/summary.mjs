import { readFileSync } from 'node:fs';
const r = JSON.parse(readFileSync(process.argv[2], 'utf8'));
console.log(`TOTAL ${r.numTotalTests} PASSED ${r.numPassedTests} FAILED ${r.numFailedTests} PENDING ${r.numPendingTests}`);
for (const f of r.testResults) {
  const n = f.assertionResults.filter(t => t.status !== 'passed' && t.status !== 'failed').length;
  if (n) console.log('NOT RUN', n, f.name.replace(/.*\//, ''));
  if (f.status === 'failed' && f.message) console.log('FILE FAILED', f.name, f.message.slice(0, 1200));
  for (const t of f.assertionResults) if (t.status === 'failed') console.log('FAILED', f.name.replace(/.*\/packages\//, ''), '>', t.fullName, '\n   ', (t.failureMessages[0] ?? '').slice(0, 1500).replace(/\n/g, '\n    '));
}
