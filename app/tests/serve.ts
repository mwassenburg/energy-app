// Lokale testserver voor Playwright: serveert de webexport (dist/) plus /forecast.json en de
// planner-API (/api/plan) met dezelfde code als op Vercel. Draaien: npx tsx tests/serve.ts [poort]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { makePlan } from '../api/_lib/planner';
import { terugblik } from '../api/_lib/terugblik';

const port = parseInt(process.argv[2] ?? '4173', 10);
const root = path.join(__dirname, '..', 'dist');
const forecast = fs.readFileSync(path.join(__dirname, '..', 'assets', 'forecast.json'));
const types: Record<string, string> = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.css': 'text/css', '.webmanifest': 'application/manifest+json' };

http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/api/plan' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      try {
        const b = JSON.parse(body);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(makePlan(b.hours, b.now, b.deadline, b.need, b.profile, b.quarters)));
      } catch (e: any) { res.statusCode = 500; res.end(JSON.stringify({ error: e?.message })); }
    });
    return;
  }
  // Backlog 57: zonder internet een "jaar" maken door de dagen uit forecast.json te herhalen.
  if (url.pathname === '/api/terugblik') {
    const fc = JSON.parse(forecast.toString());
    const days = new Map<string, number[]>();
    for (const h of fc.hours) { const k = h.time.slice(0, 10); days.set(k, [...(days.get(k) ?? []), h.price]); }
    const pattern = [...days.values()].filter((d) => d.length >= 23);
    const year = new Map<string, number[]>();
    for (let i = 0; i < 365; i++) year.set(new Date(Date.UTC(2025, 9, 20 + i)).toISOString().slice(0, 10), pattern[i % pattern.length]);
    const q = url.searchParams; const n = (k: string) => parseFloat(q.get(k) ?? '');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(terugblik(year, { kmPerYear: n('km'), kwhPer100km: n('kwh100'), marginPct: n('margin'), chargeKw: n('kw'), usableKwh: n('usable') })));
    return;
  }
  if (url.pathname === '/forecast.json') { res.setHeader('Content-Type', 'application/json'); res.end(forecast); return; }
  if (url.pathname.startsWith('/api/')) { res.statusCode = 404; res.end('{}'); return; }
  let file = path.join(root, decodeURIComponent(url.pathname));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`test server on http://localhost:${port}`));
