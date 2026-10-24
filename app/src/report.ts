// Crashes in de app melden (D29). Een fout bij een tester hoorden we tot nu toe alleen via WhatsApp.
//
// Wat we versturen: de foutmelding, de bovenste regels van de stack, het tabblad waar het gebeurde
// en het soort fout. Niet: het profiel, het kenteken, de locatie, de instellingen of de volledige
// URL met parameters. De server (api/report.ts) logt het en stuurt het naar hetzelfde ntfy-kanaal
// als de bronbewaking. Zie de privacyverklaring (A1).
import { apiUrl } from './device';

const MAX_PER_SESSION = 5;   // één kapotte render mag niet in een lus gaan melden
const SAME_MS = 60_000;
let sent = 0;
const seen = new Map<string, number>();
let waar = 'start';

/** Welk tabblad of onderdeel nu open staat; alleen de naam, niet de inhoud. */
export function setWhere(value: string): void {
  waar = value.slice(0, 60);
}

export function reportError(err: unknown, kind: 'error' | 'unhandledrejection' | 'render' = 'error'): void {
  try {
    const e = err as { message?: unknown; stack?: unknown } | null;
    const message = String(e?.message ?? err ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!message) return;
    const now = Date.now();
    const last = seen.get(message);
    if (last != null && now - last < SAME_MS) return;
    seen.set(message, now);
    if (sent >= MAX_PER_SESSION) return;
    sent++;
    const stack = typeof e?.stack === 'string' ? e.stack.split('\n').slice(1, 3).map((l) => l.trim()).join(' | ').slice(0, 300) : '';
    void fetch(apiUrl('/api/report'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, stack, where: waar, kind }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // melden mag nooit zelf een fout opleveren
  }
}

let installed = false;
/** Hangt zich aan window.onerror en unhandledrejection. Eén keer aanroepen bij het starten. */
export function installErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (ev) => reportError((ev as ErrorEvent).error ?? (ev as ErrorEvent).message, 'error'));
  window.addEventListener('unhandledrejection', (ev) => reportError((ev as PromiseRejectionEvent).reason, 'unhandledrejection'));
}
