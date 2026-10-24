// Lokale testserver: serveert de webexport (dist/) plus de API-routes met dezelfde code als op
// Vercel, en zet dezelfde headers uit vercel.json. Draaien: npx tsx tests/serve.ts [poort]
//
// Twee redenen om de echte handlers aan te roepen in plaats van ze na te doen: de app haalt de
// voorspelling sinds D18/D21 bij /api/forecast met een apparaattoken, en de Content-Security-Policy
// van D32 is alleen te toetsen door de pagina met die header te openen (console op violations).
//
// Afwijkingen van productie, met opzet:
//  * /api/terugblik rekent met een "jaar" dat uit de dagen van forecast.json herhaald is, zodat het
//    zonder internet werkt (EnergyZero wordt niet aangeroepen).
//  * DEVICE_TOKEN_SECRET wordt hier gezet als hij niet bestaat, zodat de tokens en /intern werken.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { terugblik } from '../api/_lib/terugblik';

process.env.DEVICE_TOKEN_SECRET ??= 'lokale-testserver';

const port = parseInt(process.argv[2] ?? '4173', 10);
const root = path.join(__dirname, '..', 'dist');
const forecast = fs.readFileSync(path.join(__dirname, '..', 'assets', 'forecast.json'));
const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8')) as {
  headers: { source: string; headers: { key: string; value: string }[] }[];
};
// De headers die op elk pad gelden (source "/(.*)"): CSP, HSTS, X-Frame-Options en de rest (D32).
const globalHeaders = vercel.headers.filter((h) => h.source === '/(.*)').flatMap((h) => h.headers);

const types: Record<string, string> = { '.html': 'text/html', '.js': 'application/javascript', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.css': 'text/css', '.webmanifest': 'application/manifest+json' };

/** Dezelfde URL's als op Vercel; de rewrites uit vercel.json zitten hier als tabel. */
const ROUTES: { path: string; module: string; query?: Record<string, string> }[] = [
  { path: '/api/forecast', module: '../api/forecast' },
  { path: '/api/plan', module: '../api/plan' },
  { path: '/api/car', module: '../api/car' },
  { path: '/api/token', module: '../api/client', query: { do: 'token' } },
  { path: '/api/report', module: '../api/client', query: { do: 'report' } },
  { path: '/api/intern/login', module: '../api/intern', query: { action: 'login' } },
  { path: '/api/intern/forecast', module: '../api/intern', query: { action: 'forecast' } },
];

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); } });
  });
}

/** Roept een Vercel-handler aan met een nagemaakt request en response. */
async function runHandler(mod: string, req: http.IncomingMessage, res: http.ServerResponse, query: Record<string, string>) {
  const handler = (await import(mod)).default as (q: unknown, s: unknown) => unknown;
  const body = req.method === 'POST' ? await readBody(req) : {};
  const fake = {
    status(code: number) { res.statusCode = code; return this; },
    json(payload: unknown) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(payload)); return this; },
    setHeader(k: string, v: string) { res.setHeader(k, v); },
    get headersSent() { return res.headersSent; },
  };
  await handler({ method: req.method, url: req.url, headers: req.headers, query, body }, fake);
  if (!res.writableEnded) res.end();
}

http.createServer(async (req, res) => {
  for (const h of globalHeaders) res.setHeader(h.key, h.value);
  const url = new URL(req.url ?? '/', 'http://x');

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
    res.end(JSON.stringify(terugblik(year, {
      kmPerYear: n('km'), kwhPer100km: n('kwh100'), marginPct: n('margin'), chargeKw: n('kw'), usableKwh: n('usable'),
      oncePerDay: q.get('phev') === '1',
    })));
    return;
  }

  const route = ROUTES.find((r) => r.path === url.pathname);
  if (route) {
    const query: Record<string, string> = { ...(route.query ?? {}) };
    for (const [k, v] of url.searchParams) query[k] = v;
    try {
      await runHandler(route.module, req, res, query);
    } catch (e: any) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: String(e?.message ?? e) }));
    }
    return;
  }
  if (url.pathname.startsWith('/api/')) { res.statusCode = 404; res.end('{}'); return; }

  let file = path.join(root, decodeURIComponent(url.pathname));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.setHeader('Content-Type', types[path.extname(file)] ?? 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`test server on http://localhost:${port}`));
