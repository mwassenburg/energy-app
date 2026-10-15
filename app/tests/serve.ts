// Lokale testserver voor Playwright: serveert de webexport (dist/) plus /forecast.json en de
// planner-API (/api/plan) met dezelfde code als op Vercel. Draaien: npx tsx tests/serve.ts [poort]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { makePlan } from '../api/_lib/planner';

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
  if (url.pathname === '/forecast.json') { res.setHeader('Content-Type', 'application/json'); res.end(forecast); return; }
  if (url.pathname.startsWith('/api/')) { res.statusCode = 404; res.end('{}'); return; }
  let file = path.join(root, decodeURIComponent(url.pathname));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`test server on http://localhost:${port}`));
