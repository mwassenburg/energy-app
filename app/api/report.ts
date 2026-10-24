// Crashes uit de app (D29). De app meldt een onverwachte fout hier; de server logt hem en stuurt
// hem naar hetzelfde ntfy-kanaal als de bronbewaking.
//
// Wat we bewaren: de foutmelding, de bovenste regels van de stack, op welk tabblad het gebeurde en
// welk soort browser het was. Geen profiel, geen kenteken, geen locatie, geen IP, geen volledige
// URL met parameters. Zie de privacyverklaring (A1).
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { LIMITS, limited } from './_lib/ratelimit';
import { report, withErrors } from './_lib/report';

const MAX = 1200; // meer dan dit bewaren we niet

const clean = (v: unknown, n: number): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export default withErrors('api/report', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (limited(req, res, LIMITS.report)) return undefined;
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (JSON.stringify(b).length > MAX * 4) return res.status(400).json({ error: 'te groot' });
  const message = clean(b.message, 300);
  if (!message) return res.status(400).json({ error: 'bad request' });
  await report('app', new Error(message), {
    stack: clean(b.stack, 300) || undefined,
    waar: clean(b.where, 60) || undefined,       // tabblad of onderdeel, niet de volledige URL
    soort: clean(b.kind, 30) || undefined,       // 'error' of 'unhandledrejection'
    browser: clean(req.headers['user-agent'], 120) || undefined,
  });
  return res.status(202).json({ ok: true });
});
