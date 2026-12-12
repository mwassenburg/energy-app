// Vercel laadt de API-functies als CommonJS (zie ook D38 in .github/dependabot.yml). De andere tests
// draaien via tsx en zien dus niet of een dependency nog met require() te laden is. Op 11 december
// maakte Dependabot (#74) van web-push 3.6.7 versie 4.0.0: die is alleen nog ESM. api/push/block en
// api/push/send gaven daarna bij elke aanroep 500 (FUNCTION_INVOCATION_FAILED, ook zonder login, dus al
// bij het laden) en cron-job.org zette de blokmelding op 12 december na 26 mislukte runs uit, terwijl CI
// groen stond. Of require() van ESM werkt hangt af van de Node-versie op Vercel (Node 22 in CI kan het
// wel), dus deze test kijkt niet of require() hier lukt, maar of het pakket zelf CommonJS levert.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const modules = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules');

// Runtime-dependencies die app/api importeert.
const deps = ['web-push', '@upstash/redis'];

function hasRequireExport(exp: any): boolean {
  if (!exp || typeof exp !== 'object') return false;
  if ('require' in exp || 'node' in exp && typeof exp.node === 'string' && exp.node.endsWith('.cjs')) return true;
  return Object.values(exp).some(hasRequireExport);
}

let failed = 0;
for (const name of deps) {
  const pkgPath = join(modules, name, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const esmOnly = pkg.type === 'module' && !hasRequireExport(pkg.exports);
  if (esmOnly) { failed++; console.error(`FAIL ${name}@${pkg.version} is alleen ESM; Vercel laadt app/api als CommonJS`); }
  else console.log(`ok   ${name}@${pkg.version} levert CommonJS`);
}
process.exit(failed ? 1 : 0);
