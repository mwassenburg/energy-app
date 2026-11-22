// Twee kleine dingen die de app aan de server vraagt. Samen in één functie, want het Hobby-plan van
// Vercel staat hooguit twaalf functies per deploy toe. De URL's blijven los: vercel.json schrijft
// /api/token en /api/report hierheen met ?do=.
//
//   POST /api/token   -> { token, required, ttlDays }   (D21)
//     Anoniem apparaattoken, zonder inloggen en zonder account: de app vraagt er bij de eerste start
//     een aan en bewaart hem op het toestel. Daarna gaat hij mee naar /api/forecast en /api/plan,
//     zodat het rate limit per apparaat telt en de voorspelling niet meer met één verzoek in bulk op
//     te halen is.
//
//   POST /api/report  { message, stack, where, kind } -> 202   (D29)
//     Een crash in de app. Wat we bewaren: de foutmelding, de bovenste regels van de stack, op welk
//     tabblad het gebeurde en welk soort browser het was. Geen profiel, geen kenteken, geen locatie,
//     geen IP, geen volledige URL met parameters. Zie de privacyverklaring (A1).
//
//   POST /api/signup  { email, consent, profiel, advies, voordeelDyn, kosten } -> 200
//     Aanmelding op de neutrale landingspagina /contractkeuze/: "laat me weten wanneer overstappen
//     voor mij loont". Bewaard in Redis (zie _lib/signups.ts), zonder IP of user-agent.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { LIMITS, limited } from './_lib/ratelimit';
import { issue, tokensEnabled } from './_lib/token';
import { report, withErrors } from './_lib/report';
import { parseSignup, saveSignup } from './_lib/signups';

const MAX_BODY = 5000;
const clean = (v: unknown, n: number): string => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

export default withErrors('api/client', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  const what = String(req.query.do ?? '');

  if (what === 'token') {
    if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'POST of GET' });
    if (limited(req, res, LIMITS.token)) return undefined;
    if (!tokensEnabled()) return res.status(200).json({ token: null, required: false });
    return res.status(200).json({ token: issue('d'), required: true, ttlDays: 30 });
  }

  if (what === 'report') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    if (limited(req, res, LIMITS.report)) return undefined;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (JSON.stringify(b).length > MAX_BODY) return res.status(400).json({ error: 'te groot' });
    const message = clean(b.message, 300);
    if (!message) return res.status(400).json({ error: 'bad request' });
    await report('app', new Error(message), {
      stack: clean(b.stack, 300) || undefined,
      waar: clean(b.where, 60) || undefined,       // tabblad of onderdeel, niet de volledige URL
      soort: clean(b.kind, 30) || undefined,       // 'error' of 'unhandledrejection'
      browser: clean(req.headers['user-agent'], 120) || undefined,
    });
    return res.status(202).json({ ok: true });
  }

  if (what === 'signup') {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
    if (limited(req, res, LIMITS.signup)) return undefined;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (JSON.stringify(b).length > MAX_BODY) return res.status(400).json({ error: 'te groot' });
    const s = parseSignup(b);
    if ('error' in s) return res.status(400).json({ error: s.error });
    await saveSignup(s);
    return res.status(200).json({ ok: true });
  }

  return res.status(404).json({ error: 'onbekende route' });
});
