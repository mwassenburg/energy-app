// Backlog 57: "Wat had slim laden je het afgelopen jaar opgeleverd?", zonder upload. Uit kilometers per jaar
// en het verbruik van de auto volgt hoeveel kWh je laadt; per dag van het afgelopen jaar rekenen we één
// laadbeurt: inpluggen om 18:00 (meteen laden) tegenover de goedkoopste uren tussen 18:00 en 07:00 (besluit
// Mattijs 19 okt). Het gemiddelde verschil per kWh maal de kWh per jaar is de besparing. Opslag en
// energiebelasting vallen weg in het verschil; de btw niet (verschil x 1,21). D14 is dus niet nodig.

export const PLUG_HOUR = 18; // inpluggen, lokale tijd
export const READY_HOUR = 7; // klaar, volgende ochtend
const VAT = 1.21;

export type TerugblikInput = {
  kmPerYear: number; kwhPer100km: number; marginPct: number; chargeKw: number; usableKwh: number;
  /** Backlog 58: plug-in hybride. Hooguit één laadbeurt per dag; wat er niet in past valt af. */
  oncePerDay?: boolean;
};
export type Terugblik = {
  kwhPerYear: number; sessionKwh: number; sessionsPerYear: number; days: number;
  /** Backlog 58: er paste niet elke dag genoeg in één laadbeurt; kwhPerYear is naar beneden bijgesteld. */
  cappedToDaily?: boolean;
  /** Wat de kilometers aan kWh vragen, vóór die bijstelling. */
  kwhWanted?: number;
  savingPerKwh: number;      // EUR/kWh incl. btw, gemiddeld over de dagen
  savingPerYear: number;     // EUR incl. btw
  savingPerSession: number;  // EUR incl. btw
  naiveBeursPerKwh: number;  // gemiddelde beursprijs bij meteen laden (EUR/kWh ex btw), voor het percentage
  smartBeursPerKwh: number;
  from: string; to: string;  // YYYY-MM-DD van de gebruikte periode
  bestMonth?: { month: string; savingPerKwh: number } | null;
};

/** prices: per lokale dag de 24 (of 23/25) uurprijzen vanaf 00:00, EUR/kWh ex btw (kaal). Sleutel YYYY-MM-DD. */
export function terugblik(prices: Map<string, number[]>, inp: TerugblikInput): Terugblik | null {
  const kwhWanted = (Math.max(0, inp.kmPerYear) * inp.kwhPer100km) / 100 * (1 + (inp.marginPct ?? 10) / 100);
  let kwhPerYear = kwhWanted;
  if (kwhPerYear <= 0 || inp.chargeKw <= 0) return null;
  // Laadbeurten: zo weinig per week als kan, maar een laadbeurt is hooguit 20% naar 80% van de accu en vult
  // hooguit de halve nacht. Wie langzaam laadt (stopcontact) laadt dus vaker en korter, zoals in het echt;
  // anders vult één grote laadbeurt de hele nacht en valt er niets te kiezen.
  const window = (24 - PLUG_HOUR) + READY_HOUR;
  const weekly = kwhPerYear / 52;
  const cap = Math.max(1, Math.min(0.6 * inp.usableKwh, 0.5 * window * inp.chargeKw));
  let perWeek = 1;
  while (perWeek < 7 && weekly / perWeek > cap) perWeek++;
  const sessionKwh = Math.max(1, Math.min(weekly / perWeek, 0.6 * inp.usableKwh, window * inp.chargeKw));
  // Backlog 58: bij een plug-in hybride vraagt het aantal kilometers vaak meer kWh dan er in één
  // laadbeurt per dag past (20 naar 80% van een kleine accu). Dan rekenen we met wat er wel in past
  // en zeggen we dat, in plaats van een bedrag te laten zien dat niet te halen is.
  let cappedToDaily = false;
  if (inp.oncePerDay && kwhPerYear / sessionKwh > 365) {
    kwhPerYear = sessionKwh * 365;
    cappedToDaily = true;
  }
  const keys = [...prices.keys()].sort();
  const naiveP: number[] = [], smartP: number[] = [], perMonth = new Map<string, { s: number; n: number }>();
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = prices.get(keys[i])!, b = prices.get(keys[i + 1])!;
    if (a.length < 23 || b.length < 23) continue;
    const win = [...a.slice(PLUG_HOUR), ...b.slice(0, READY_HOUR)];
    const naive = fill(win, sessionKwh, inp.chargeKw, false);
    const smart = fill(win, sessionKwh, inp.chargeKw, true);
    if (naive == null || smart == null) continue;
    naiveP.push(naive); smartP.push(smart);
    const m = keys[i].slice(0, 7); const cur = perMonth.get(m) ?? { s: 0, n: 0 };
    perMonth.set(m, { s: cur.s + (naive - smart), n: cur.n + 1 });
  }
  if (naiveP.length < 30) return null;
  const avg = (xs: number[]) => xs.reduce((x, y) => x + y, 0) / xs.length;
  const naiveB = avg(naiveP), smartB = avg(smartP);
  const savingPerKwh = (naiveB - smartB) * VAT;
  let best: Terugblik['bestMonth'] = null;
  for (const [m, v] of perMonth) if (v.n >= 20 && (!best || v.s / v.n * VAT > best.savingPerKwh)) best = { month: m, savingPerKwh: (v.s / v.n) * VAT };
  return {
    kwhPerYear, kwhWanted, cappedToDaily, sessionKwh, sessionsPerYear: kwhPerYear / sessionKwh, days: naiveP.length,
    savingPerKwh, savingPerYear: savingPerKwh * kwhPerYear, savingPerSession: savingPerKwh * sessionKwh,
    naiveBeursPerKwh: naiveB, smartBeursPerKwh: smartB, from: keys[0], to: keys[keys.length - 1], bestMonth: best,
  };
}

/** Gemiddelde prijs per kWh als je `kwh` laadt in `win` (uurprijzen), meteen vanaf het begin of in de goedkoopste uren. */
function fill(win: number[], kwh: number, kw: number, cheapest: boolean): number | null {
  const order = win.map((p, i) => ({ p, i }));
  if (cheapest) order.sort((x, y) => x.p - y.p || x.i - y.i);
  let left = kwh, cost = 0;
  for (const h of order) {
    if (left <= 1e-9) break;
    const take = Math.min(kw, left);
    cost += take * h.p; left -= take;
  }
  return left > 1e-6 ? null : cost / kwh;
}

/** Zet uurprijzen (sleutel: begin van het uur in ms UTC) om naar per lokale dag een rij van uurprijzen vanaf 00:00. */
export function byLocalDay(hourly: Map<number, number>): Map<string, number[]> {
  const fmt = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false });
  const days = new Map<string, { h: number; p: number }[]>();
  for (const [ms, p] of [...hourly.entries()].sort((a, b) => a[0] - b[0])) {
    const s = fmt.format(new Date(ms)); // "YYYY-MM-DD HH"
    const k = s.slice(0, 10); const h = parseInt(s.slice(11, 13), 10);
    const arr = days.get(k) ?? []; arr.push({ h, p }); days.set(k, arr);
  }
  const out = new Map<string, number[]>();
  for (const [k, arr] of days) out.set(k, arr.map((x) => x.p));
  return out;
}
