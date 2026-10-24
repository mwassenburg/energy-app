// Alle unit-tests van de app achter elkaar (D22). Elk testbestand is een los script dat met een
// foutcode stopt; deze runner start ze en vat samen wat er faalde.
//   cd app && npm test
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here).filter((f) => f.endsWith('.test.ts')).sort();

let failed = 0;
for (const f of files) {
  process.stdout.write(`\n── ${f}\n`);
  const r = spawnSync(process.execPath, ['--import', 'tsx', join(here, f)], { stdio: 'inherit' });
  if (r.status !== 0) { failed++; console.error(`FAIL ${f} (exit ${r.status})`); }
}

console.log(`\n${files.length} testbestand(en), ${failed} gefaald`);
process.exit(failed ? 1 : 0);
