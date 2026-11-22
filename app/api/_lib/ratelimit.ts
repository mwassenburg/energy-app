// Rate limit per aanroeper (D20, D30). Eén script mag ons IP bij EnergyZero niet laten blokkeren
// en de Vercel-rekening niet opdrijven.
//
// Let op wat dit wel en niet is: de teller staat in het geheugen van één Vercel-instantie. Vercel
// start meerdere instanties naast elkaar en ruimt ze op, dus het echte plafond is hoger dan het
// getal hieronder en een bezoeker kan na een koude start opnieuw beginnen. Dat is genoeg om een
// script dat in een lus loopt af te remmen; het is geen beveiliging. Wie een hard plafond wil,
// heeft gedeelde opslag nodig (Upstash of Vercel KV, zie D30).

import type { VercelRequest, VercelResponse } from '@vercel/node';

type Bucket = { count: number; resetMs: number };
const buckets = new Map<string, Bucket>();
const MAX_KEYS = 5000; // plafond op het geheugen van één instantie

/** Het IP van de bezoeker zoals Vercel het doorgeeft; valt terug op "onbekend". */
export function clientIp(req: VercelRequest): string {
  const h = req.headers;
  const fwd = (h['x-forwarded-for'] ?? h['x-real-ip'] ?? '') as string | string[];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd).split(',')[0].trim();
  return first || 'onbekend';
}

export type Limit = { perMinute: number; name: string };

/**
 * Telt één aanroep voor `key`. Geeft `false` terug als het plafond voor deze minuut al bereikt is.
 * `retryAfter` is het aantal seconden tot de volgende minuut.
 */
export function take(key: string, limit: Limit): { ok: boolean; retryAfter: number; remaining: number } {
  const now = Date.now();
  const k = `${limit.name}:${key}`;
  let b = buckets.get(k);
  if (!b || b.resetMs <= now) {
    if (buckets.size > MAX_KEYS) for (const [kk, v] of buckets) if (v.resetMs <= now) buckets.delete(kk);
    b = { count: 0, resetMs: now + 60_000 };
    buckets.set(k, b);
  }
  b.count++;
  const retryAfter = Math.max(1, Math.ceil((b.resetMs - now) / 1000));
  return { ok: b.count <= limit.perMinute, retryAfter, remaining: Math.max(0, limit.perMinute - b.count) };
}

/**
 * Plafond voor deze aanroep. Antwoordt zelf met 429 en geeft `false` terug; de route stopt dan.
 * `key` is standaard het IP, maar een route met apparaattoken geeft dat token mee: dan deelt een
 * heel kantoor achter één IP niet hetzelfde plafond.
 */
export function limited(req: VercelRequest, res: VercelResponse, limit: Limit, key?: string): boolean {
  const r = take(key ?? clientIp(req), limit);
  res.setHeader('X-RateLimit-Limit', String(limit.perMinute));
  res.setHeader('X-RateLimit-Remaining', String(r.remaining));
  if (r.ok) return false;
  res.setHeader('Retry-After', String(r.retryAfter));
  res.status(429).json({ error: 'Te veel verzoeken. Probeer het over een minuut opnieuw.' });
  return true;
}

/** Plafonds per route. Ruim boven normaal gebruik: één bezoeker haalt de voorspelling een paar keer per sessie op. */
export const LIMITS = {
  forecast: { perMinute: 30, name: 'forecast' },
  plan: { perMinute: 40, name: 'plan' },        // de planner rekent live mee tijdens het draaien aan de wielen
  car: { perMinute: 10, name: 'car' },
  terugblik: { perMinute: 10, name: 'terugblik' },
  token: { perMinute: 10, name: 'token' },
  internLogin: { perMinute: 5, name: 'intern-login' },  // D19: een korte code mag niet te raden zijn
  intern: { perMinute: 30, name: 'intern' },
  zaptec: { perMinute: 20, name: 'zaptec' },
  subscribe: { perMinute: 20, name: 'subscribe' },
  report: { perMinute: 10, name: 'report' },
  signup: { perMinute: 5, name: 'signup' },   // aanmelden op /contractkeuze/
} satisfies Record<string, Limit>;
