import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, TextInput, ActivityIndicator } from 'react-native';
import Slider from '@react-native-community/slider';
import type { Forecast } from '../types';
import { Card, H1, H2, P, Small, Pills } from '../components/ui';
import PriceChart from '../components/PriceChart';
import ActivePlan from '../components/ActivePlan';
import { CarFields } from '../components/CarFields';
import { Wheel } from '../components/Wheel';
import { nowIso, nowIsoMinute, todayKey, labelDay, SUPPLIERS, allIn } from '../lib';
import { requestPlan, rawNeedKwh, needKwh, fullRangeKm, usableKwh, type Need, type Plan, type Window } from '../planner';
import { useSettings } from '../settings';
import { localToMs, toEntry, upsert, ensureRoutinePlan, nextRoutineDeadline, fmtDay, fmtTime, eur } from '../plans';
import { C } from '../theme';

// Laadplan (backlog 3, 9, 11, 38): klaar-moment met snelkeuzes en draaiwiel, behoefte standaard
// "tot 80%" of in kilometers, advies dat live meerekent zonder verzendknop, en de autovelden
// achter een uitklapper. Het plan komt pas in de lijst (en levert later de vraag "heb je geladen?")
// als je op "Dit plan gebruiken" tikt.

const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
const MAX_DAYS = 7;
const DEBOUNCE_MS = 350;

const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
const fmtKwh = (v: number) => (v < 10 ? v.toFixed(1).replace('.', ',').replace(',0', '') : v.toFixed(0));
function fmtHours(h: number): string {
  if (h < 0.75) return 'minder dan een uur';
  if (h < 1.25) return 'ongeveer een uur';
  const r = h < 3 ? Math.round(h * 2) / 2 : Math.round(h);
  return `zo'n ${String(r).replace('.', ',')} uur`;
}
function dayOffsetOf(dateKey: string): number {
  return Math.round((new Date(dateKey + 'T12:00:00').getTime() - new Date(todayKey(0) + 'T12:00:00').getTime()) / 86400000);
}

export default function PlanScreen({ data }: { data: Forecast }) {
  const { s, set, setProfile, ledger, setLedger, simple } = useSettings();
  const profile = s.profile;

  // ----- Klaar-moment (9, 38) -----
  const lastKey = data.hours.length ? data.hours[data.hours.length - 1].time.slice(0, 10) : todayKey(1);
  const maxDay = Math.max(1, Math.min(MAX_DAYS, dayOffsetOf(lastKey)));
  const nowHour = parseInt(nowIso().slice(11, 13), 10);
  const [day, setDay] = useState(1);
  const [hour, setHour] = useState(7);
  const dayOptions = useMemo(() => {
    const out: { v: number; l: string }[] = [];
    for (let d = 0; d <= maxDay; d++) {
      if (d === 0 && nowHour >= 23) continue;
      out.push({ v: d, l: d === 0 ? 'vandaag' : d === 1 ? 'morgen' : labelDay(todayKey(d) + 'T12:00:00') });
    }
    return out;
  }, [maxDay, nowHour]);
  const hourOptions = useMemo(() => {
    const from = day === 0 ? nowHour + 1 : 0;
    const out: { v: number; l: string }[] = [];
    for (let h = from; h < 24; h++) out.push({ v: h, l: hh(h) });
    return out;
  }, [day, nowHour]);
  useEffect(() => { if (!hourOptions.some((o) => o.v === hour) && hourOptions.length) setHour(hourOptions[0].v); }, [hourOptions, hour]);
  useEffect(() => { if (!dayOptions.some((o) => o.v === day) && dayOptions.length) setDay(dayOptions[0].v); }, [dayOptions, day]);

  const quick = useMemo(() => {
    const q: { v: string; l: string; d: number; h?: number }[] = [{ v: 'tomorrow7', l: 'Morgenochtend', d: 1, h: 7 }];
    for (const d of [3, 5, 7]) if (d <= maxDay) q.push({ v: `d${d}`, l: `Over ${d} dagen`, d });
    return q;
  }, [maxDay]);
  const quickValue = quick.find((q) => q.d === day && (q.h == null || q.h === hour))?.v ?? '';
  const pickQuick = (v: string) => { const q = quick.find((x) => x.v === v); if (!q) return; setDay(q.d); if (q.h != null) setHour(q.h); };

  const dl = `${todayKey(day)}T${hh(hour)}`;
  const dlMs = useMemo(() => localToMs(data, dl), [data, dl]);

  // ----- Behoefte (11, 3) -----
  const [need, setNeed] = useState<Need>({ mode: 'target', socNow: s.routine.socAssumed, socTarget: 80, km: 100, kwh: 20 });
  const raw = rawNeedKwh(need, profile);
  const kwhNeed = needKwh(need, profile);
  const hoursNeed = kwhNeed / profile.chargeKw;
  const needLine = (() => {
    if (kwhNeed <= 0.05) return need.mode === 'full' || need.mode === 'target' ? 'De accu is al vol genoeg; er hoeft niets geladen te worden.' : 'Vul in hoeveel je wilt laden.';
    const tail = `${fmtKwh(kwhNeed)} kWh, ${fmtHours(hoursNeed)} laden.`;
    if (raw.capped && need.mode === 'km') return `Dat is meer dan een volle accu (ongeveer ${Math.round(fullRangeKm(profile) / 5) * 5} km). We plannen een volle accu: ${tail}`;
    if (raw.capped) return `Dat is meer dan je accu kan (${fmtKwh(usableKwh(profile))} kWh). We plannen een volle accu: ${tail}`;
    return `Dat is ongeveer ${tail}`;
  })();

  // ----- Advies, live (38) -----
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const reqId = useRef(0);
  const needKey = JSON.stringify(need);
  const profileKey = JSON.stringify(profile);
  useEffect(() => {
    const id = ++reqId.current;
    if (kwhNeed <= 0.05) { setPlan(null); setBusy(false); return; }
    setBusy(true);
    const t = setTimeout(async () => {
      try {
        const p = await requestPlan(data.hours, nowIsoMinute(), dl, need, profile, data.quarters);
        if (id !== reqId.current) return;
        setPlan(p); setErr(null);
      } catch (e: any) {
        if (id !== reqId.current) return;
        setErr(e?.message ?? 'Plannen mislukt.');
      } finally { if (id === reqId.current) setBusy(false); }
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [dl, needKey, profileKey, data]);

  const [savedKey, setSavedKey] = useState<string | null>(null);
  const planKey = plan ? `${dl}|${plan.needKwh.toFixed(2)}|${plan.cost.toFixed(3)}` : null;
  const usePlan = () => {
    if (!plan?.feasible) return;
    setLedger((l) => upsert(l, toEntry(plan, dlMs, profile.supplier, false, need)));
    setSavedKey(planKey);
  };

  // ----- Overig -----
  const [carOpen, setCarOpen] = useState(false);
  const totalRealised = ledger.reduce((sum, e) => sum + (e.realisedSaving ?? 0), 0);
  const anyMeasured = ledger.some((e) => e.realised);
  const routineDl = nextRoutineDeadline(s.routine);
  const [routineSoc, setRoutineSoc] = useState(s.routine.socAssumed);
  const [routineBusy, setRoutineBusy] = useState(false);
  const replan = async () => {
    setRoutineBusy(true); setErr(null);
    try {
      const r = await ensureRoutinePlan(data, profile, s.routine, ledger, routineSoc);
      if (r.entry) setLedger(r.ledger);
      set({ routine: { ...s.routine, socAssumed: routineSoc } });
    } catch (e: any) { setErr(e?.message ?? 'Plannen mislukt.'); } finally { setRoutineBusy(false); }
  };

  const chartHours = useMemo(() => data.hours.filter((h) => h.time.slice(0, 13) >= nowIso().slice(0, 13) && h.time < dl), [data, dl]);
  const highlights = useMemo(() => {
    if (!plan?.feasible) return [];
    const idx = new Map(chartHours.map((h, i) => [h.time, i]));
    const seen = new Set<number>();
    for (const h of plan.hours) { const i = idx.get(h.time.slice(0, 13) + h.time.slice(13).replace(/:\d\d:\d\d/, ':00:00')); if (i != null) seen.add(i); }
    return [...seen].map((i) => ({ start: i, end: i + 1 }));
  }, [plan, chartHours]);

  const carName = profile.make ? `${profile.make} ${profile.model ?? ''}`.trim() : 'Jouw auto';
  const needOptions = [
    { v: 'target' as const, l: `Tot ${need.socTarget}%` },
    { v: 'km' as const, l: 'Kilometers' },
    { v: 'full' as const, l: 'Vol' },
    { v: 'kwh' as const, l: 'kWh' },
  ];

  return (
    <View>
      <View style={styles.top}>
        <View style={{ flex: 1 }}>
          <H1>Laadplan</H1>
          <P muted>Zeg wanneer de auto klaar moet zijn en hoeveel je wilt laden. Wij kiezen de goedkoopste uren.</P>
        </View>
        <View style={styles.saved}><Text style={styles.savedL}>bespaard</Text><Text style={styles.savedV}>{eur(totalRealised)}</Text>{anyMeasured && <Text style={styles.savedL}>deels gemeten</Text>}</View>
      </View>

      <View style={{ marginTop: 14 }}><ActivePlan /></View>

      {s.level === 'vanzelf' && (
        <Card>
          <H2>Routine</H2>
          {s.routine.enabled ? (
            <View>
              <P>{s.routine.mode === 'full' ? 'Vol' : `Tot ${s.routine.socTarget}%`} om {hh(s.routine.hour)} op {DAYS.filter((_, i) => s.routine.days[i]).join(', ')}.{routineDl ? ` Volgende: ${fmtDay(localToMs(data, routineDl))} ${fmtTime(localToMs(data, routineDl))}.` : ''}</P>
              <SocSlider label="Hoe vol is de accu nu?" value={routineSoc} onChange={setRoutineSoc} />
              <Pressable style={styles.ctaSmall} onPress={replan} disabled={routineBusy}><Text style={styles.ctaText}>{routineBusy ? 'Even rekenen…' : 'Plan bijwerken'}</Text></Pressable>
              <Small>WattNu maakt het plan voor je volgende routine-moment automatisch. Routine aanpassen kan onder Meer.</Small>
            </View>
          ) : (
            <P muted>Je routine staat nog uit. Kies onder Meer › Mijn instellingen je dagen en tijd en zet hem aan; pas dan plant WattNu elke dag voor je. Tot die tijd maak je hieronder zelf een plan, en WattNu vraagt alleen naar plannen die je zelf maakte.</P>
          )}
        </Card>
      )}

      <Card>
        <H2>Wanneer moet de auto klaar zijn?</H2>
        <Pills options={quick.map(({ v, l }) => ({ v, l }))} value={quickValue} onChange={pickQuick} />
        <View style={styles.wheels} testID="deadline-wheels">
          <Wheel options={dayOptions} value={day} onChange={setDay} big={simple} testID="wheel-day" />
          <Wheel options={hourOptions} value={hour} onChange={setHour} big={simple} testID="wheel-hour" />
        </View>
        <Small>Klaar op {labelDay(dl + ':00', true)} om {hh(hour)}. Draai aan de wielen voor een andere dag of tijd.</Small>
      </Card>

      <Card>
        <H2>Hoeveel wil je laden?</H2>
        <Pills options={needOptions} value={need.mode} onChange={(m) => setNeed({ ...need, mode: m })} />
        {(need.mode === 'full' || need.mode === 'target') && <SocSlider label="Hoe vol is de accu nu?" value={need.socNow} onChange={(v) => setNeed({ ...need, socNow: v })} />}
        {need.mode === 'target' && !simple && <SocSlider label="Tot hoeveel procent laden?" value={need.socTarget} min={10} onChange={(v) => setNeed({ ...need, socTarget: v })} />}
        {need.mode === 'km' && <Stepper value={need.km} unit="km" step={25} onChange={(v) => setNeed({ ...need, km: v })} testID="km" />}
        {need.mode === 'kwh' && <Stepper value={need.kwh} unit="kWh" step={5} onChange={(v) => setNeed({ ...need, kwh: v })} testID="kwh" />}
        <Small>{needLine}</Small>
        {need.mode === 'target' && simple && <Small>Tot 80% is wat de meeste autofabrikanten aanraden voor dagelijks gebruik; dat is beter voor de accu.</Small>}
      </Card>

      {err && <Card><Text style={styles.err}>{err}</Text></Card>}
      {plan && !plan.feasible && !err && <Card><Text style={styles.err}>{plan.reason}</Text></Card>}

      {plan && plan.feasible && (
        <Card style={styles.result}>
          <View style={styles.resultHead}>
            {plan.saving >= 0.05
              ? <Text style={styles.big} testID="saving">{eur(plan.saving)} goedkoper</Text>
              : <Text style={styles.big} testID="saving">Even goedkoop als meteen laden</Text>}
            {busy && <ActivityIndicator color={C.accent} />}
          </View>
          <Text style={styles.bigSub}>
            {plan.saving >= 0.05
              ? `dan meteen laden (${plan.savingPct.toFixed(0)}%), voor ${fmtKwh(plan.needKwh)} kWh.`
              : `De prijs verandert tot dan nauwelijks. Dit zijn de goedkoopste uren voor ${fmtKwh(plan.needKwh)} kWh (${eur(plan.cost)}).`}
          </Text>
          {/* Backlog 43: dezelfde drie bedragen als de terugkoppeling na het laden (4), zodat vooraf en achteraf op elkaar aansluiten. */}
          {plan.saving >= 0.05 && (
            <View style={styles.savingRow}>
              <View style={styles.savingCell}><Text style={styles.savingK}>Dit plan</Text><Text style={styles.savingV}>{eur(plan.cost)}</Text></View>
              <View style={styles.savingCell}><Text style={styles.savingK}>Meteen laden</Text><Text style={styles.savingV}>{eur(plan.naiveCost)}</Text></View>
              <View style={styles.savingCell}><Text style={styles.savingK}>Je bespaart</Text><Text style={[styles.savingV, { color: C.accent }]}>{eur(plan.saving)}</Text></View>
            </View>
          )}
          <Timeline windows={plan.windows} deadlineMs={dlMs} />
          {plan.windows.map((w, i) => (
            <View key={i} style={styles.win}>
              <View style={[styles.dot, w.forecast && styles.dotF]} />
              <Text style={styles.winT}><Text style={{ fontWeight: '700' }}>{fmtDay(w.startMs)} {fmtTime(w.startMs)}</Text> tot {fmtTime(w.endMs)}</Text>
              <Text style={styles.winP}>{w.kwh.toFixed(1).replace('.', ',')} kWh{!simple ? ` · ${(w.avgPrice * 100).toFixed(1).replace('.', ',')} ct` : ''}</Text>
            </View>
          ))}
          {plan.containsForecast && <Text style={styles.note}>Open bolletjes zijn verwachte uren. De echte prijzen voor die dag komen rond 13:00; kijk dan nog eens.</Text>}
          {!simple && plan.usedKnownInstead && plan.knownAlternative && (
            <Text style={styles.note}>We kozen zekere uren. Een plan op verwachte uren zou {eur(plan.knownAlternative.saving - plan.saving)} extra kunnen besparen, maar dat verschil valt binnen de onzekerheid.</Text>
          )}
          {!simple && !plan.usedKnownInstead && plan.knownAlternative && <Text style={styles.note}>Alternatief zonder verwachte uren: {eur(plan.knownAlternative.saving)} bespaard.</Text>}
          {plan.peakWarning && <Text style={[styles.note, styles.noteErr]}>{plan.peakWarning}</Text>}
          {savedKey === planKey
            ? <View style={styles.savedBox}><Text style={styles.savedBoxT}>✓ Dit plan staat in je lijst. Na {fmtDay(dlMs)} {fmtTime(dlMs)} vragen we of het gelukt is.</Text></View>
            : <Pressable style={[styles.cta, busy && { opacity: 0.6 }]} onPress={usePlan} disabled={busy} testID="use-plan"><Text style={styles.ctaText}>Dit plan gebruiken</Text></Pressable>}
          {!simple && (
            <View style={{ marginTop: 12 }}>
              <PriceChart hours={chartHours} transform={(p) => allIn(p, profile.supplier)} mode={chartHours.length > 30 ? 'week' : 'day'} height={160} highlights={highlights} />
            </View>
          )}
        </Card>
      )}
      {!plan && busy && <Card><View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}><ActivityIndicator color={C.accent} /><P muted>Even rekenen…</P></View></Card>}

      <Card>
        <Pressable onPress={() => setCarOpen(!carOpen)} style={styles.fold} testID="car-fold">
          <View style={{ flex: 1 }}>
            <Text style={styles.foldT}>{carName}</Text>
            <Text style={styles.foldS}>{fmtKwh(profile.batteryKwh)} kWh accu · laadt {String(profile.chargeKw).replace('.', ',')} kW thuis</Text>
          </View>
          <Text style={styles.foldLink}>{carOpen ? 'Inklappen ˄' : 'Aanpassen ›'}</Text>
        </Pressable>
        {carOpen && (
          <View style={{ marginTop: 12 }}>
            <CarFields p={profile} setProfile={setProfile} />
            <Small>Prijzen van {profile.supplier === 'generic' ? 'een gemiddelde leverancier' : SUPPLIERS[profile.supplier]?.name ?? 'je leverancier'}{profile.quarterPlanning ? ', per kwartier' : ''}. Leverancier wijzigen kan onder Meer.</Small>
          </View>
        )}
      </Card>

      <Card>
        <H2>Mijn besparingen</H2>
        {ledger.length === 0 && <P muted>Nog geen plannen. Tik op "Dit plan gebruiken"; na het klaar-moment vragen we of het gelukt is en zie je hier wat je bespaarde.</P>}
        {ledger.slice(0, 15).map((e) => (
          <View key={e.id} style={styles.row}>
            <Text style={styles.rowT}><Text style={{ fontWeight: '700' }}>{fmtDay(e.deadlineMs)} {fmtTime(e.deadlineMs)}</Text> · {e.needKwh.toFixed(0)} kWh{e.auto ? ' · routine' : ''}</Text>
            {e.status === 'planned' ? <Text style={[styles.st, { color: C.muted }]}>{e.deadlineMs > Date.now() ? 'gepland' : 'wacht op bevestiging'} · {eur(e.plannedSaving)}</Text>
              : e.status === 'charged' ? <Text style={[styles.st, { color: C.accent }]}>✓ {eur(e.realisedSaving ?? 0)}{e.realised ? ' gemeten' : ' verwacht'}</Text>
              : <Text style={[styles.st, { color: C.muted }]}>overgeslagen</Text>}
          </View>
        ))}
        {ledger.some((e) => e.status === 'charged') && (
          <Small>
            "Gemeten" betekent: wat de laadpaal die uren werkelijk aan de auto gaf, tegen de echte uurprijs.
            "Verwacht" is nog de besparing die het plan vooraf berekende.
            {ledger.some((e) => (e.realised?.estKwh ?? 0) > 0.05)
              ? ' Uren die de laadpaal in één keer meldde zitten niet in de gemeten besparing; die staan apart op het interne tabblad Laadpaal.'
              : ''}
          </Small>
        )}
      </Card>
    </View>
  );
}

export function SocSlider({ label, value, onChange, min = 0 }: { label: string; value: number; onChange: (v: number) => void; min?: number }) {
  return (
    <View style={{ marginVertical: 6 }}>
      <Text style={{ color: C.ink, fontSize: 15, fontWeight: '700', marginBottom: 2 }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text style={{ fontSize: 30, fontWeight: '800', color: C.ink, width: 84 }}>{value}<Text style={{ fontSize: 14, color: C.muted }}>%</Text></Text>
        <Slider style={{ flex: 1, height: 36 }} minimumValue={min} maximumValue={100} step={5} value={value}
          minimumTrackTintColor={C.accent} maximumTrackTintColor={C.line} thumbTintColor={C.accent} onValueChange={(v) => onChange(Math.round(v))} />
      </View>
    </View>
  );
}

/** Groot getal met min en plus (backlog 11): te bedienen zonder toetsenbord, maar ook direct te typen. */
function Stepper({ value, unit, step, onChange, testID }: { value: number; unit: string; step: number; onChange: (v: number) => void; testID?: string }) {
  const [txt, setTxt] = useState(String(value));
  useEffect(() => { setTxt(String(value)); }, [value]);
  const bump = (d: number) => onChange(Math.max(0, Math.round((value + d) / step) * step));
  return (
    <View style={styles.stepper}>
      <Pressable onPress={() => bump(-step)} style={styles.stepBtn} accessibilityLabel={`${step} ${unit} minder`} testID={testID ? `${testID}-minus` : undefined}><Text style={styles.stepBtnT}>−</Text></Pressable>
      <View style={styles.stepMid}>
        <TextInput value={txt} keyboardType="number-pad" inputMode="numeric" style={styles.stepInput} testID={testID ? `${testID}-input` : undefined}
          onChangeText={(t) => { setTxt(t); const v = parseFloat(t.replace(',', '.')); if (!isNaN(v)) onChange(v); }} selectTextOnFocus />
        <Text style={styles.stepUnit}>{unit}</Text>
      </View>
      <Pressable onPress={() => bump(step)} style={styles.stepBtn} accessibilityLabel={`${step} ${unit} meer`} testID={testID ? `${testID}-plus` : undefined}><Text style={styles.stepBtnT}>+</Text></Pressable>
    </View>
  );
}

function Timeline({ windows, deadlineMs }: { windows: Window[]; deadlineMs: number }) {
  const now = Date.now();
  const span = Math.max(deadlineMs - now, 1);
  return (
    <View style={{ marginVertical: 12 }}>
      <View style={styles.tl}>
        {windows.map((w, i) => {
          const a = Math.max(0, (w.startMs - now) / span) * 100, b = Math.min(100, (w.endMs - now) / span) * 100;
          return <View key={i} style={[styles.tlSeg, w.forecast && styles.tlSegF, { left: `${a}%`, width: `${Math.max(b - a, 1.5)}%` }]} />;
        })}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
        <Small>nu · {fmtTime(now)}</Small><Small>klaar · {fmtDay(deadlineMs)} {fmtTime(deadlineMs)}</Small>
      </View>
    </View>
  );
}

export function NumField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  const [txt, setTxt] = useState(String(value));
  useEffect(() => { setTxt(String(value)); }, [value]);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldL}>{label}</Text>
      <TextInput value={txt} keyboardType="decimal-pad" inputMode="decimal" style={styles.input}
        onChangeText={(t) => { setTxt(t); const v = parseFloat(t.replace(',', '.')); if (!isNaN(v)) onChange(v); }} />
    </View>
  );
}

const styles = StyleSheet.create({
  savingRow: { flexDirection: 'row', gap: 8, marginTop: 10, marginBottom: 4 },
  savingCell: { flex: 1, backgroundColor: 'rgba(255,255,255,0.6)', borderRadius: 10, padding: 10 },
  savingK: { fontSize: 12, color: C.muted },
  savingV: { fontSize: 18, fontWeight: '800', color: C.ink, marginTop: 2 },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  saved: { alignItems: 'flex-end', paddingTop: 6 },
  savedL: { fontSize: 11, color: C.muted },
  savedV: { fontSize: 18, fontWeight: '800', color: C.accent },
  wheels: { flexDirection: 'row', gap: 10, marginTop: 6, marginBottom: 8 },
  cta: { backgroundColor: C.ink, borderRadius: 12, paddingVertical: 14, alignItems: 'center', marginTop: 16, marginBottom: 4 },
  ctaSmall: { backgroundColor: C.ink, borderRadius: 12, paddingVertical: 10, alignItems: 'center', marginTop: 6, marginBottom: 8 },
  ctaText: { color: '#fff', fontWeight: '700', fontSize: 16 },
  savedBox: { marginTop: 14, backgroundColor: C.accentSoft, borderRadius: 12, padding: 12 },
  savedBoxT: { color: C.accent, fontWeight: '700', fontSize: 15, lineHeight: 21 },
  err: { color: C.warn, fontSize: 15, lineHeight: 22 },
  result: { backgroundColor: '#F2FAF5' },
  resultHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  big: { fontSize: 30, fontWeight: '800', color: C.accent, letterSpacing: -0.5, flexShrink: 1 },
  bigSub: { color: C.muted, fontSize: 14, marginTop: 4, lineHeight: 20 },
  tl: { height: 30, backgroundColor: '#E6EBE7', borderRadius: 8, overflow: 'hidden', position: 'relative' },
  tlSeg: { position: 'absolute', top: 0, bottom: 0, backgroundColor: C.accent, borderRadius: 4 },
  tlSegF: { backgroundColor: C.forecast },
  win: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: C.line },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.accent },
  dotF: { backgroundColor: '#fff', borderWidth: 2.5, borderColor: C.forecast },
  winT: { flex: 1, fontSize: 15, color: C.ink },
  winP: { fontSize: 13, color: C.muted },
  note: { marginTop: 10, fontSize: 13, color: '#8A5A00', backgroundColor: '#FDF3E3', borderRadius: 8, padding: 10, lineHeight: 18 },
  noteErr: { color: C.warn, backgroundColor: C.warnSoft },
  fold: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  foldT: { fontSize: 16, fontWeight: '700', color: C.ink },
  foldS: { fontSize: 13, color: C.muted, marginTop: 2 },
  foldLink: { color: C.accent, fontWeight: '700', fontSize: 15 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 8 },
  stepBtn: { width: 56, height: 56, borderRadius: 14, borderWidth: 1, borderColor: C.line, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  stepBtnT: { fontSize: 30, fontWeight: '700', color: C.ink, lineHeight: 34 },
  stepMid: { flex: 1, flexDirection: 'row', alignItems: 'baseline', justifyContent: 'center', gap: 4 },
  stepInput: { fontSize: 40, fontWeight: '800', color: C.ink, letterSpacing: -1, textAlign: 'center', minWidth: 90, paddingVertical: 4 },
  stepUnit: { fontSize: 18, color: C.muted, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 9, borderTopWidth: 1, borderTopColor: C.line, gap: 8 },
  rowT: { flex: 1, fontSize: 14, color: C.ink },
  st: { fontSize: 13, fontWeight: '700' },
  field: { flexBasis: '47%', flexGrow: 1, marginTop: 6 },
  fieldL: { fontSize: 12, color: C.muted, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, fontWeight: '600', color: C.ink, backgroundColor: '#fff' },
});
