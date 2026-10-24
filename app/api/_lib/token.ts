// Ondertekende tokens, zonder inloggen en zonder opslag (D19 en D21).
//
// Twee soorten:
//  * apparaattoken ("d"), 30 dagen geldig: de app vraagt er bij de eerste start een aan bij
//    /api/token en stuurt hem mee naar /api/forecast en /api/plan. Daarmee is de voorspelling geen
//    bestand meer dat met één verzoek in bulk op te halen is (D21), en heeft het rate limit een
//    sleutel per apparaat in plaats van per IP (D20).
//  * interne sessie ("i"), 12 uur geldig: wat je krijgt nadat de server de toegangscode van /intern
//    heeft goedgekeurd (D19). De code zelf gaat daarna nergens meer mee.
//
// Een token is geen bewijs van wie je bent; het is er om bulkgebruik duur te maken. Dat is precies
// wat D21 ervan verwacht: scrapen blijft kunnen, maar wordt handwerk per apparaat.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';

export type Kind = 'd' | 'i';
const TTL_MS: Record<Kind, number> = { d: 30 * 24 * 3600_000, i: 12 * 3600_000 };

/**
 * De code van /intern, als sha256 van de kleine letters zonder witruimte. INTERN_CODE_SHA256 in de
 * omgeving wint; de constante is de code zoals die nu is. Elke keer uit de omgeving lezen, zodat een
 * gewijzigde code meteen geldt (en de tests hem kunnen zetten).
 */
export function internCodeHash(): string {
  return process.env.INTERN_CODE_SHA256
    ?? 'ffdc9a7956718ea53ab72283f7bf07e3a50efadeb24159ff3af104084e362384';
}

/**
 * Sleutel om mee te ondertekenen. DEVICE_TOKEN_SECRET is de bedoelde variabele; PUSH_SECRET en
 * CRON_SECRET staan al in de omgeving en dienen als terugval, zodat een deploy zonder de nieuwe
 * variabele niet meteen de hele app op slot zet. Interne sessies hangen daarnaast aan de codehash:
 * verandert de code, dan verlopen alle openstaande sessies meteen.
 */
function keyFor(kind: Kind): Buffer | null {
  const base = process.env.DEVICE_TOKEN_SECRET || process.env.PUSH_SECRET || process.env.CRON_SECRET;
  if (!base) return null;
  return createHash('sha256').update(`wattnu|${kind}|${base}|${kind === 'i' ? internCodeHash() : ''}`).digest();
}

/** Of de server tokens kan ondertekenen. Zonder sleutel blijft alleen het rate limit over. */
export function tokensEnabled(): boolean {
  return keyFor('d') !== null;
}

const b64 = (b: Buffer) => b.toString('base64url');

export function issue(kind: Kind, now = Date.now()): string | null {
  const key = keyFor(kind);
  if (!key) return null;
  const body = b64(Buffer.from(JSON.stringify({ k: kind, exp: now + TTL_MS[kind] })));
  return `${body}.${b64(createHmac('sha256', key).update(body).digest())}`;
}

export function verify(kind: Kind, token: string | undefined, now = Date.now()): boolean {
  const key = keyFor(kind);
  if (!key) return false;
  if (!token || token.length > 400) return false;
  const [body, sig] = token.split('.');
  if (!body || !sig) return false;
  const want = createHmac('sha256', key).update(body).digest();
  let got: Buffer;
  try { got = Buffer.from(sig, 'base64url'); } catch { return false; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return false;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString()) as { k?: string; exp?: number };
    return p.k === kind && typeof p.exp === 'number' && p.exp > now;
  } catch {
    return false;
  }
}

/** Of de opgegeven code de code van /intern is. Vergelijking in constante tijd (D19). */
export function codeMatches(code: unknown): boolean {
  if (typeof code !== 'string' || code.length > 200) return false;
  const got = createHash('sha256').update(code.trim().toLowerCase()).digest();
  const want = Buffer.from(internCodeHash(), 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

export function bearer(req: VercelRequest): string | undefined {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return undefined;
  const m = /^Bearer (.+)$/.exec(h.trim());
  return m ? m[1] : undefined;
}

/** De sleutel voor het rate limit: het apparaattoken als dat er is, anders het IP. Kort gehasht. */
export function limitKey(req: VercelRequest, ip: string): string {
  const t = bearer(req);
  return t ? `d:${createHash('sha256').update(t).digest('hex').slice(0, 16)}` : `ip:${ip}`;
}

/**
 * Eist een geldig apparaattoken. Antwoordt zelf met 401 en geeft `false` terug; de app haalt dan een
 * nieuw token bij /api/token en probeert het nog één keer. Zonder sleutel op de server laten we de
 * aanroep door (anders is de app na een deploy zonder de variabele onbruikbaar) en loggen we dat.
 */
export function requireDevice(req: VercelRequest, res: VercelResponse): boolean {
  if (!tokensEnabled()) {
    console.warn('[token] geen DEVICE_TOKEN_SECRET, PUSH_SECRET of CRON_SECRET: apparaattoken niet afgedwongen');
    return true;
  }
  if (verify('d', bearer(req))) return true;
  res.status(401).json({ error: 'apparaattoken ontbreekt of is verlopen', need: 'device-token' });
  return false;
}

/** Eist een geldige interne sessie (D19). Zonder sleutel op de server kan niemand erin: fail closed. */
export function requireIntern(req: VercelRequest, res: VercelResponse): boolean {
  if (verify('i', bearer(req))) return true;
  if (!tokensEnabled()) {
    res.status(503).json({ error: 'De server kan geen sessies ondertekenen: zet DEVICE_TOKEN_SECRET in de Vercel-omgeving (zie docs/draaiboek.md).' });
    return false;
  }
  res.status(401).json({ error: 'Niet (meer) ingelogd op de interne pagina.', need: 'intern-login' });
  return false;
}
