// Foutmeldingen uit de app en de API-routes zien (D29). Een mislukte modelrun valt op (GitHub-mail,
// ntfy, sitecheck), maar een 500 uit een API-route of een crash bij een tester niet; dat hoorden we
// alleen via WhatsApp.
//
// Wat eruit gaat: waar het misging, de foutmelding en de bovenste regels van de stack. Geen
// persoonsgegevens: geen kenteken, geen profiel, geen IP, geen volledige URL met parameters.
// Hetzelfde ntfy-kanaal als de bronbewaking (ALERT_NTFY_TOPIC); zonder topic wordt alleen gelogd.

const SEEN = new Map<string, number>();
const THROTTLE_MS = 10 * 60_000; // dezelfde fout hooguit één keer per tien minuten naar ntfy
const MAX_KEYS = 500;

/** Korte, veilige samenvatting van een fout: melding plus de eerste twee regels van de stack. */
export function describe(err: unknown): { message: string; stack: string } {
  const e = err as { message?: unknown; stack?: unknown } | null;
  const message = String(e?.message ?? err ?? 'onbekende fout').slice(0, 300);
  const stack = typeof e?.stack === 'string'
    ? e.stack.split('\n').slice(1, 3).map((l) => l.trim()).join(' | ').slice(0, 300)
    : '';
  return { message, stack };
}

function throttled(key: string): boolean {
  const now = Date.now();
  if (SEEN.size > MAX_KEYS) for (const [k, t] of SEEN) if (now - t > THROTTLE_MS) SEEN.delete(k);
  const last = SEEN.get(key);
  if (last != null && now - last < THROTTLE_MS) return true;
  SEEN.set(key, now);
  return false;
}

/**
 * Meldt een fout. Altijd in de Vercel-log (daar staat ook het verzoek erbij), en bij een ernstige
 * fout ook op ntfy. Faalt nooit zelf: een kapotte melding mag het antwoord niet omzeep helpen.
 */
export async function report(where: string, err: unknown, extra?: Record<string, string | number | boolean | undefined>): Promise<void> {
  const { message, stack } = describe(err);
  const bits = extra ? Object.entries(extra).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${v}`).join(' ') : '';
  console.error(`[fout] ${where}: ${message}${stack ? ` (${stack})` : ''}${bits ? ` ${bits}` : ''}`);
  const topic = process.env.ALERT_NTFY_TOPIC;
  if (!topic) return;
  if (throttled(`${where}:${message}`)) return;
  try {
    await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: { Title: `WattNu: fout in ${where}`, Priority: 'default', Tags: 'rotating_light' },
      body: `${message}${stack ? `\n${stack}` : ''}${bits ? `\n${bits}` : ''}`,
    });
  } catch (e) {
    console.warn('[fout] ntfy mislukt', e);
  }
}

type Handler<Req, Res> = (req: Req, res: Res) => Promise<unknown> | unknown;

/**
 * Omhulsel om een route: een fout die erdoorheen glipt wordt gemeld en geeft een nette 500 in
 * plaats van de standaard Vercel-foutpagina.
 */
export function withErrors<Req extends { url?: string; method?: string }, Res extends { status: (n: number) => { json: (b: unknown) => unknown }; headersSent?: boolean }>(
  where: string,
  handler: Handler<Req, Res>,
): Handler<Req, Res> {
  return async (req, res) => {
    try {
      return await handler(req, res);
    } catch (err) {
      await report(where, err, { method: req.method, path: String(req.url ?? '').split('?')[0] });
      if (!res.headersSent) return res.status(500).json({ error: 'Er ging iets mis op de server. Probeer het later opnieuw.' });
      return undefined;
    }
  };
}
