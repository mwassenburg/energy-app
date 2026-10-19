// Backlog 52: seintje "jouw laadplan begint". Draaien: cd app && npx tsx tests/plan-alert.test.ts
import { planAlertAt as apiAt, planStartMessage, type PushSettings } from '../api/_lib/push';
import { planAlertAt as appAt } from '../src/plans';
import { DEFAULT_PROFILE } from '../src/planner';

let fails = 0;
const ok = (label: string, cond: boolean, extra?: unknown) => { if (!cond) { fails++; console.error('FAIL', label, extra ?? ''); } };
// Lokale tijd 20 okt 2026 (zomertijd, +02:00)
const at = (hhmm: string, day = '2026-10-20') => new Date(`${day}T${hhmm}:00+02:00`).getTime();
const hm = (ms: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));

// Dezelfde regel in app en server
for (const t of ['14:00', '06:45', '23:00', '02:00', '22:30', '07:00']) for (const lead of [15, 30, 60]) {
  const a = appAt(at(t), lead), b = apiAt(at(t), lead);
  ok(`pariteit ${t} ${lead}`, a.atMs === b.atMs && a.night === b.night, [a, b]);
}
ok('dag 30 min', hm(apiAt(at('14:00'), 30).atMs) === '13:30' && !apiAt(at('14:00'), 30).night);
ok('nacht 02:00 -> 22:00 dag ervoor', hm(apiAt(at('02:00', '2026-10-21'), 30).atMs) === '22:00' && apiAt(at('02:00', '2026-10-21'), 30).night);
ok('nacht 23:00 -> 22:00 zelfde dag', hm(apiAt(at('23:00'), 15).atMs) === '22:00');
ok('07:00 is dag', !apiAt(at('07:00'), 15).night && hm(apiAt(at('07:00'), 15).atMs) === '06:45');

const fc = { meta: { generated_at: '' }, hours: [] } as any;
const base: PushSettings = { hasEV: true, routine: { enabled: false, days: [true, true, true, true, true, false, false], hour: 7, mode: 'target', socTarget: 80, socAssumed: 40 }, profile: DEFAULT_PROFILE, planAlert: { enabled: true, leadMin: 30 },
  plans: [{ id: 'abc', firstStartMs: at('14:00'), firstEndMs: at('16:00'), lastEndMs: at('16:00'), deadlineMs: at('18:00') }] };
ok('te vroeg', planStartMessage(fc, base, [], '2026-10-20T13:00', at('13:00')) === null);
const m = planStartMessage(fc, base, [], '2026-10-20T13:30', at('13:30'));
ok('op tijd', !!m && m.key === 'p-abc' && m.msg.title.includes('30 minuten'), m);
ok('binnen marge', !!planStartMessage(fc, base, [], '2026-10-20T13:24', at('13:24')));
ok('al verstuurd', planStartMessage(fc, base, ['p-abc'], '2026-10-20T13:30', at('13:30')) === null);
ok('uit', planStartMessage(fc, { ...base, planAlert: { enabled: false, leadMin: 30 } }, [], '2026-10-20T13:30', at('13:30')) === null);
ok('na start niet meer', planStartMessage(fc, base, [], '2026-10-20T14:05', at('14:05')) === null);
const night: PushSettings = { ...base, plans: [{ id: 'n1', firstStartMs: at('02:00', '2026-10-21'), firstEndMs: at('05:00', '2026-10-21'), lastEndMs: at('05:00', '2026-10-21'), deadlineMs: at('07:00', '2026-10-21') }] };
ok('nacht niet om 21:00', planStartMessage(fc, night, [], '2026-10-20T21:00', at('21:00')) === null);
const n = planStartMessage(fc, night, [], '2026-10-20T22:00', at('22:00'));
ok('nacht om 22:00', !!n && n.msg.title === 'Sluit de auto vanavond aan' && n.msg.body.includes('vannacht om 02:00'), n);
ok('nacht later gemaakt: alsnog', !!planStartMessage(fc, night, [], '2026-10-20T23:40', at('23:40')));

if (fails) { console.error(`${fails} fout(en)`); process.exit(1); }
console.log('plan-alert: alles goed');
