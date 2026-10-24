// Tijd in Europe/Amsterdam zonder aannames over de offset (D27, klokwissel).
// Gedeeld door de app en de API-routes (api/_lib importeert dit bestand).
//
// Waarom: op de dag van de klokwissel heeft de dag twee offsets (+02:00 tot 03:00, daarna +01:00).
// De offset van het eerste uur van die dag gebruiken voor een tijd later op de dag zit er een uur naast.

export const TZ_AMS = 'Europe/Amsterdam';

const PARTS = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ_AMS, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** Offset van Amsterdam ten opzichte van UTC op moment `ms`, in minuten (60 in de winter, 120 in de zomer). */
export function amsOffsetMin(ms: number): number {
  const p: Record<string, string> = {};
  for (const x of PARTS.formatToParts(new Date(ms))) p[x.type] = x.value;
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((wall - Math.floor(ms / 60000) * 60000) / 60000);
}

/**
 * Amsterdamse wandkloktijd "YYYY-MM-DDTHH" of "YYYY-MM-DDTHH:MM" naar epoch ms.
 * Bij de dubbele uren van de wintertijdwissel (02:00 tot 03:00) kiest dit de tweede keer (+01:00);
 * een tijd die bij de zomertijdwissel niet bestaat, schuift een uur op.
 */
export function amsLocalToMs(local: string): number {
  const [d, t = '00'] = local.split('T');
  const [Y, M, D] = d.split('-').map(Number);
  const [h, mi = 0] = t.split(':').map(Number);
  const wall = Date.UTC(Y, M - 1, D, h, mi);
  const first = wall - amsOffsetMin(wall) * 60000;
  return wall - amsOffsetMin(first) * 60000;
}

/** Sorteervolgorde op het echte moment, niet op de tekst (02:00+01:00 komt ná 02:00+02:00). */
export const byInstant = (a: { time: string }, b: { time: string }) => Date.parse(a.time) - Date.parse(b.time);

/** Sleutel voor "dit uur" die de twee uren 02:00 op de wisseldag uit elkaar houdt: "YYYY-MM-DDTHH+01:00". */
export const hourKey = (iso: string) => iso.slice(0, 13) + iso.slice(19);
