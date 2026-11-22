// Aanmeldingen van de neutrale landingspagina /contractkeuze/ ("laat me weten wanneer overstappen
// voor mij loont"). Eén Redis-hash `contractkeuze:signups`, veld = e-mailadres in kleine letters,
// waarde = JSON. Opnieuw aanmelden overschrijft het profiel, zo ontstaan geen dubbelen.
// Bewust geen IP, user-agent of naam: alleen het adres, de toestemming en de antwoorden op de pagina.
import { Redis } from '@upstash/redis';

const KEY = 'contractkeuze:signups';
let client: Redis | undefined;
function redis(): Redis {
  if (client) return client;
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error('Redis niet gekoppeld: KV_REST_API_URL en KV_REST_API_TOKEN ontbreken');
  client = new Redis({ url, token, automaticDeserialization: false });
  return client;
}

export type Signup = {
  email: string;
  consent: true;
  createdAt: string;
  updatedAt: string;
  bron: string;
  advies: 'vast' | 'varp' | 'dyn' | null;
  voordeelDyn: number | null;
  kosten: { vast: number | null; variabel: number | null; dynamisch: number | null } | null;
  profiel: { pv: number; ev: boolean; wp: boolean; flex: number; zeker: number; kwh: number };
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const num = (v: unknown, lo: number, hi: number): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : null;
};

/** Controleert en schoont de body van de pagina op. Geeft een foutmelding of een Signup zonder tijden. */
export function parseSignup(b: any): { error: string } | Omit<Signup, 'createdAt' | 'updatedAt'> {
  const email = String(b?.email ?? '').trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) return { error: 'ongeldig e-mailadres' };
  if (b?.consent !== true) return { error: 'toestemming ontbreekt' };
  const p = b?.profiel ?? {};
  const k = b?.kosten;
  return {
    email,
    consent: true,
    bron: String(b?.bron ?? 'contractkeuze').replace(/[^a-z0-9-]/gi, '').slice(0, 40) || 'contractkeuze',
    advies: ['vast', 'varp', 'dyn'].includes(b?.advies) ? b.advies : null,
    voordeelDyn: num(b?.voordeelDyn, -100000, 100000),
    kosten: k && typeof k === 'object' ? { vast: num(k.vast, -100000, 100000), variabel: num(k.variabel, -100000, 100000), dynamisch: num(k.dynamisch, -100000, 100000) } : null,
    profiel: { pv: num(p.pv, 0, 50000) ?? 0, ev: !!p.ev, wp: !!p.wp, flex: Math.min(1, Math.max(0, Number(p.flex) || 0)), zeker: num(p.zeker, 0, 2) ?? 0, kwh: num(p.kwh, 0, 15000) ?? 0 },
  };
}

export async function saveSignup(s: Omit<Signup, 'createdAt' | 'updatedAt'>): Promise<void> {
  const r = redis();
  const prev = await r.hget<string>(KEY, s.email);
  let createdAt = new Date().toISOString();
  if (typeof prev === 'string') { try { createdAt = (JSON.parse(prev) as Signup).createdAt ?? createdAt; } catch { /* oud record onleesbaar, opnieuw beginnen */ } }
  const rec: Signup = { ...s, createdAt, updatedAt: new Date().toISOString() };
  await r.hset(KEY, { [s.email]: JSON.stringify(rec) });
}
