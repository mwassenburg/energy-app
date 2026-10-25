// Unit-tests voor de serverlagen van D19, D20, D21 en D30, en voor de UX-punten 62 en 63.
// Draaien: cd app && npx tsx tests/productiewaardig.test.ts
import { codeMatches, issue, verify, bearer, limitKey, tokensEnabled } from '../api/_lib/token';
import { LIMITS, clientIp, take } from '../api/_lib/ratelimit';
import { describe as describeError } from '../api/_lib/report';
import { terugblik } from '../api/_lib/terugblik';
import { overview, overviewSummary } from '../src/overview';
import { dayLabel, pickDayLabelMode } from '../src/chart';
import type { LedgerEntry } from '../src/store';

let fails = 0;
function ok(label: string, cond: boolean, extra?: unknown) {
  if (!cond) { fails++; console.error(`FAIL ${label}`, extra ?? ''); }
}

// ---------------------------------------------------------------------------------------------
// D19 en D21: ondertekende tokens
// ---------------------------------------------------------------------------------------------
process.env.DEVICE_TOKEN_SECRET = 'test-geheim-voor-de-tests';
ok('tokens aan met een sleutel', tokensEnabled());

const d = issue('d')!;
ok('apparaattoken geldig', verify('d', d));
ok('apparaattoken is geen interne sessie', !verify('i', d));
const i = issue('i')!;
ok('interne sessie geldig', verify('i', i));
ok('interne sessie is geen apparaattoken', !verify('d', i));

ok('gesleuteld token wordt geweigerd', !verify('d', d.slice(0, -3) + 'aaa'));
ok('ander lichaam wordt geweigerd', !verify('d', `${Buffer.from(JSON.stringify({ k: 'd', exp: Date.now() + 1e9 })).toString('base64url')}.${d.split('.')[1]}`));
ok('leeg token wordt geweigerd', !verify('d', '') && !verify('d', undefined));
ok('onzin wordt geweigerd', !verify('d', 'abc') && !verify('d', 'a.b.c'));
ok('te lang token wordt geweigerd', !verify('d', 'x'.repeat(500)));

// Verlopen: een apparaattoken gaat 30 dagen mee, een sessie 12 uur.
const over31Dagen = Date.now() + 31 * 24 * 3600_000;
ok('apparaattoken verloopt na 30 dagen', !verify('d', d, over31Dagen));
ok('apparaattoken geldt na 29 dagen', verify('d', d, Date.now() + 29 * 24 * 3600_000));
ok('sessie verloopt na 12 uur', !verify('i', i, Date.now() + 13 * 3600_000));
ok('sessie geldt na 11 uur', verify('i', i, Date.now() + 11 * 3600_000));

// Een andere sleutel op de server maakt oude tokens ongeldig.
process.env.DEVICE_TOKEN_SECRET = 'een-ander-geheim';
ok('token van een andere sleutel wordt geweigerd', !verify('d', d));
process.env.DEVICE_TOKEN_SECRET = 'test-geheim-voor-de-tests';
ok('token werkt weer met de eigen sleutel', verify('d', d));

// Verandert de interne code, dan verlopen openstaande sessies meteen (de sleutel hangt aan de codehash).
process.env.INTERN_CODE_SHA256 = 'f'.repeat(64);
ok('sessie verloopt bij een nieuwe code', !verify('i', i));
delete process.env.INTERN_CODE_SHA256;
ok('sessie werkt weer bij de oude code', verify('i', i));

// Zonder sleutel op de server kan er niets ondertekend worden.
const bewaard = process.env.DEVICE_TOKEN_SECRET;
delete process.env.DEVICE_TOKEN_SECRET; delete process.env.PUSH_SECRET; delete process.env.CRON_SECRET;
ok('zonder sleutel geen tokens', !tokensEnabled() && issue('d') === null && !verify('d', d));
process.env.DEVICE_TOKEN_SECRET = bewaard;

// D19: de code zelf
const CODE = 'wattnu-test';
process.env.INTERN_CODE_SHA256 = require('node:crypto').createHash('sha256').update(CODE).digest('hex');
ok('juiste code', codeMatches(CODE));
ok('hoofdletters en witruimte maken niet uit', codeMatches('  WattNu-Test '));
ok('verkeerde code', !codeMatches('wattnu-tes'));
ok('leeg', !codeMatches('') && !codeMatches(null) && !codeMatches(undefined));
ok('geen string', !codeMatches(42 as unknown as string));
ok('absurd lange invoer', !codeMatches('x'.repeat(1000)));
delete process.env.INTERN_CODE_SHA256;

// Bearer-header en de sleutel voor het rate limit
ok('bearer leest het token', bearer({ headers: { authorization: `Bearer ${d}` } } as never) === d);
ok('bearer zonder header', bearer({ headers: {} } as never) === undefined);
ok('bearer met een ander schema', bearer({ headers: { authorization: `Basic ${d}` } } as never) === undefined);
const keyMetToken = limitKey({ headers: { authorization: `Bearer ${d}` } } as never, '1.2.3.4');
const keyZonder = limitKey({ headers: {} } as never, '1.2.3.4');
ok('sleutel per apparaat bij een token', keyMetToken.startsWith('d:') && !keyMetToken.includes(d), keyMetToken);
ok('sleutel per IP zonder token', keyZonder === 'ip:1.2.3.4');

// ---------------------------------------------------------------------------------------------
// D30: rate limit
// ---------------------------------------------------------------------------------------------
const limiet = { perMinute: 3, name: `test-${Math.random()}` };
const uitkomsten = [1, 2, 3, 4].map(() => take('iemand', limiet));
ok('eerste drie mogen', uitkomsten.slice(0, 3).every((r) => r.ok), uitkomsten);
ok('de vierde niet', !uitkomsten[3].ok);
ok('retry-after is ten hoogste een minuut', uitkomsten[3].retryAfter > 0 && uitkomsten[3].retryAfter <= 60);
ok('resterend loopt af', uitkomsten[0].remaining === 2 && uitkomsten[2].remaining === 0, uitkomsten.map((r) => r.remaining));
ok('een andere aanroeper heeft zijn eigen teller', take('iemand-anders', limiet).ok);
ok('een andere route heeft zijn eigen teller', take('iemand', { perMinute: 1, name: `test2-${Math.random()}` }).ok);
ok('plafonds zijn ruim boven normaal gebruik', LIMITS.forecast.perMinute >= 10 && LIMITS.plan.perMinute >= 20);
ok('inloggen op /intern is streng', LIMITS.internLogin.perMinute <= 5);

ok('ip uit x-forwarded-for', clientIp({ headers: { 'x-forwarded-for': '9.9.9.9, 10.0.0.1' } } as never) === '9.9.9.9');
ok('ip onbekend zonder header', clientIp({ headers: {} } as never) === 'onbekend');

// ---------------------------------------------------------------------------------------------
// D29: wat er in een foutmelding terechtkomt
// ---------------------------------------------------------------------------------------------
const beschreven = describeError(new Error('iets ging stuk'));
ok('melding overgenomen', beschreven.message === 'iets ging stuk');
ok('stack ingekort', beschreven.stack.length <= 300);
ok('geen stack is geen probleem', describeError('gewoon tekst').message === 'gewoon tekst');
ok('melding afgekapt op 300 tekens', describeError(new Error('x'.repeat(1000))).message.length === 300);

// ---------------------------------------------------------------------------------------------
// Backlog 58: terugblik met hooguit één laadbeurt per dag (plug-in hybride)
// ---------------------------------------------------------------------------------------------
const prijzen = new Map<string, number[]>();
for (let dag = 1; dag <= 200; dag++) {
  const key = `2026-${String(Math.ceil(dag / 31)).padStart(2, '0')}-${String(((dag - 1) % 31) + 1).padStart(2, '0')}`;
  // duur in de avond, goedkoop na middernacht: dan valt er iets te verschuiven
  prijzen.set(key, Array.from({ length: 24 }, (_, h) => (h >= 18 || h < 1 ? 0.30 : 0.05)));
}
// BMW 530e-achtig: 17 kWh accu, 3,7 kW laden. Bij 20.000 km past de behoefte niet in één laadbeurt per dag.
const phevIn = { kmPerYear: 20000, kwhPer100km: 20, marginPct: 10, chargeKw: 3.7, usableKwh: 17 };
const zonderCap = terugblik(prijzen, phevIn)!;
const metCap = terugblik(prijzen, { ...phevIn, oncePerDay: true })!;
ok('zonder cap meer dan één laadbeurt per dag', zonderCap.sessionsPerYear > 365, zonderCap.sessionsPerYear);
ok('met cap hooguit één per dag', metCap.sessionsPerYear <= 365 + 1e-9, metCap.sessionsPerYear);
ok('met cap gemarkeerd', metCap.cappedToDaily === true);
ok('gevraagde kWh blijft zichtbaar', metCap.kwhWanted! > metCap.kwhPerYear, [metCap.kwhWanted, metCap.kwhPerYear]);
ok('besparing is lager dan zonder cap', metCap.savingPerYear < zonderCap.savingPerYear, [metCap.savingPerYear, zonderCap.savingPerYear]);
ok('besparing per kWh verandert niet', Math.abs(metCap.savingPerKwh - zonderCap.savingPerKwh) < 1e-9);

const evIn = { kmPerYear: 12000, kwhPer100km: 18, marginPct: 10, chargeKw: 11, usableKwh: 60 };
const ev = terugblik(prijzen, evIn)!;
const evCap = terugblik(prijzen, { ...evIn, oncePerDay: true })!;
ok('een gewone EV raakt de cap niet', !evCap.cappedToDaily && Math.abs(ev.savingPerYear - evCap.savingPerYear) < 1e-9);

// ---------------------------------------------------------------------------------------------
// Backlog 62: Mijn overzicht
// ---------------------------------------------------------------------------------------------
const basis: Omit<LedgerEntry, 'id' | 'status' | 'realisedSaving'> = {
  createdAt: '2026-10-01T18:00:00.000Z', deadlineMs: Date.parse('2026-10-02T07:00:00+02:00'),
  needKwh: 20, supplier: 'generic', plannedCost: 4, naiveCost: 6, plannedSaving: 2,
  containsForecast: false, windows: [],
};
const ledger: LedgerEntry[] = [
  // gemeten
  { ...basis, id: 'a', status: 'charged', realisedSaving: 1.8,
    realised: { source: 'zaptec', at: '2026-10-02T08:00:00Z', user: null, kwh: 18, cost: 3.6, hours: 3, estKwh: 2, estCost: 0.4, estSaving: 0.1, missingPrice: false } },
  // gemeten, goedkoper per kWh
  { ...basis, id: 'b', status: 'charged', deadlineMs: Date.parse('2026-10-05T07:00:00+02:00'), realisedSaving: 2,
    realised: { source: 'zaptec', at: '2026-10-05T08:00:00Z', user: null, kwh: 10, cost: 1.0, hours: 2, estKwh: 0, estCost: 0, estSaving: 0, missingPrice: false } },
  // bevestigd, niet gemeten
  { ...basis, id: 'c', status: 'charged', deadlineMs: Date.parse('2026-10-06T07:00:00+02:00'), realisedSaving: null },
  // nog niet bevestigd en overgeslagen: tellen niet mee
  { ...basis, id: 'd', status: 'planned', realisedSaving: null },
  { ...basis, id: 'e', status: 'skipped', realisedSaving: null },
];
const o = overview(ledger);
ok('gemeten kWh', Math.abs(o.measured.kwh - 28) < 1e-9, o.measured);
ok('gemeten kosten', Math.abs(o.measured.cost - 4.6) < 1e-9, o.measured);
ok('gemeten laadbeurten', o.measured.sessions === 2);
ok('verdeelde kWh apart', Math.abs(o.estKwhSpread - 2) < 1e-9);
ok('goedkoopste gemeten laadbeurt is b (10 ct/kWh)', o.measured.cheapest?.date === '2026-10-05' && Math.abs(o.measured.cheapest!.perKwh - 0.1) < 1e-9, o.measured.cheapest);
ok('geschat uit één plan', o.estimated.sessions === 1 && Math.abs(o.estimated.kwh - 20) < 1e-9 && Math.abs(o.estimated.cost - 4) < 1e-9, o.estimated);
ok('geplande en overgeslagen plannen tellen niet mee', o.measured.sessions + o.estimated.sessions === 3);
ok('samenvatting met ≈ zodra er een schatting in zit', overviewSummary(ledger).startsWith('≈'), overviewSummary(ledger));
ok('samenvatting zonder laadbeurten', overviewSummary([]) === 'Nog geen laadbeurten');
const alleenGemeten = overviewSummary(ledger.filter((e) => e.id === 'a' || e.id === 'b'));
ok('samenvatting zonder ≈ als alles gemeten is', !alleenGemeten.startsWith('≈'), alleenGemeten);

// ---------------------------------------------------------------------------------------------
// Backlog 63: daglabels in de weekgrafiek
// ---------------------------------------------------------------------------------------------
// De vorm geldt voor de hele as, gekozen op de smalste dag en het langste label. Eerst koos de code
// per dag, en dan kreeg 1 november "zo 1" terwijl de rest "zo" was. Gezien in de browser op 375 px.
const VOL = 'zo 25'.length;   // langste "do 15"-vorm
const KORT = 'zo'.length;
ok('ruime dag: volle label', pickDayLabelMode(60, 12, VOL, KORT) === 'vol');
// 360 px Android: ongeveer 35 px per dag. Voorheen viel het label hier weg.
ok('smalle dag: dagnaam', pickDayLabelMode(35, 12, VOL, KORT) === 'kort');
ok('zeer smalle dag: om de dag', pickDayLabelMode(12, 12, VOL, KORT) === 'omdedag');
ok('op 360 px staat er altijd iets', [35, 39, 44].every((w) => pickDayLabelMode(w, 12, VOL, KORT) !== 'omdedag'));
ok('ook bij groter lettertype', [35, 39, 44].every((w) => pickDayLabelMode(w, 13, VOL, KORT) !== 'omdedag'));
// De as blijft consistent: een korte datum krijgt niet ineens een andere vorm dan de rest.
ok('kort blijft kort, ook bij "zo 1"', dayLabel('kort', 'zo 1', 'zo', true) === 'zo' && dayLabel('kort', 'za 31', 'za', false) === 'za');
ok('vol blijft vol', dayLabel('vol', 'zo 1', 'zo', false) === 'zo 1');
ok('om de dag: even wel, oneven niet', dayLabel('omdedag', 'zo 1', 'zo', true) === 'zo 1' && dayLabel('omdedag', 'ma 2', 'ma', false) === null);

if (fails) { console.error(`\n${fails} fout(en)`); process.exit(1); }
console.log('productiewaardig: alles goed');
