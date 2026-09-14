// Shared plan helpers: ledger entries, the active plan, and the automatic routine (niveau 3).
import type { Forecast } from './types';
import { requestPlan, type Plan, type Profile, type Need } from './planner';
import type { LedgerEntry } from './store';
import { nowIsoMinute, todayKey } from './lib';
import type { Routine } from './settings';

export const TZ = 'Europe/Amsterdam';
export const fmtTime = (ms: number) => new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
export const fmtDay = (ms: number) => new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ms));
export const eur = (v: number) => `€ ${v.toFixed(2).replace('.', ',')}`;

/** Amsterdam-local "YYYY-MM-DDTHH:MM" to epoch ms, using the offset the forecast hours carry. */
export function localToMs(data: Forecast, dl: string): number {
  const exact = data.hours.find((h) => h.time.startsWith(dl));
  if (exact) return new Date(exact.time).getTime();
  const sameDay = data.hours.find((h) => h.time.startsWith(dl.slice(0, 10)));
  return new Date(`${dl}:00${sameDay ? sameDay.time.slice(19) : '+02:00'}`).getTime();
}

export function toEntry(p: Plan, dlMs: number, supplier: string, auto: boolean, need: Need): LedgerEntry {
  return {
    id: Math.random().toString(36).slice(2, 8), createdAt: new Date().toISOString(),
    deadlineMs: dlMs, needKwh: p.needKwh, supplier,
    plannedCost: p.cost, naiveCost: p.naiveCost, plannedSaving: p.saving, containsForecast: p.containsForecast,
    windows: p.windows.map((w) => ({ startMs: w.startMs, endMs: w.endMs, kwh: w.kwh, forecast: w.forecast })),
    status: 'planned', realisedSaving: null, auto, need,
  };
}

/** Replace any open plan with the same deadline (within an hour) by the new one. */
export function upsert(l: LedgerEntry[], e: LedgerEntry): LedgerEntry[] {
  return [e, ...l.filter((x) => !(x.status === 'planned' && Math.abs(x.deadlineMs - e.deadlineMs) < 3600000))].slice(0, 100);
}

export function activePlan(l: LedgerEntry[]): LedgerEntry | null {
  const now = Date.now();
  return l.filter((e) => e.status === 'planned' && e.deadlineMs > now).sort((a, b) => a.deadlineMs - b.deadlineMs)[0] ?? null;
}
export function plansToConfirm(l: LedgerEntry[]): LedgerEntry[] {
  const now = Date.now();
  return l.filter((e) => e.status === 'planned' && e.deadlineMs <= now);
}

/** Next deadline of the routine: today at `hour` if still ahead and today is a routine day, else the next routine day. */
export function nextRoutineDeadline(r: Routine): string | null {
  if (!r.enabled || !r.days.some(Boolean)) return null;
  const now = nowIsoMinute();
  for (let d = 0; d < 8; d++) {
    const key = todayKey(d);
    const dow = (new Date(key + 'T12:00:00').getDay() + 6) % 7; // ma=0
    if (!r.days[dow]) continue;
    const dl = `${key}T${String(r.hour).padStart(2, '0')}:00`;
    if (dl > now) return dl;
  }
  return null;
}

/** Make sure the routine's next deadline has a plan; returns the (new or existing) entry. */
export async function ensureRoutinePlan(data: Forecast, profile: Profile, r: Routine, ledger: LedgerEntry[], socNow?: number): Promise<{ entry: LedgerEntry | null; ledger: LedgerEntry[]; plan: Plan | null }> {
  const dl = nextRoutineDeadline(r);
  if (!dl) return { entry: null, ledger, plan: null };
  const dlMs = localToMs(data, dl);
  const existing = ledger.find((e) => e.status === 'planned' && Math.abs(e.deadlineMs - dlMs) < 3600000);
  if (existing && socNow == null) return { entry: existing, ledger, plan: null };
  const need: Need = { mode: r.mode, socNow: socNow ?? existing?.need?.socNow ?? r.socAssumed, socTarget: r.socTarget, km: 0, kwh: 0 };
  const plan = await requestPlan(data.hours, nowIsoMinute(), dl, need, profile, data.quarters);
  if (!plan.feasible) return { entry: existing ?? null, ledger, plan };
  const entry = toEntry(plan, dlMs, profile.supplier, true, need);
  return { entry, ledger: upsert(ledger, entry), plan };
}
