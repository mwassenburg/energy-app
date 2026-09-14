import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable, TextInput } from 'react-native';
import Slider from '@react-native-community/slider';
import type { Forecast } from '../types';
import { Card, H1, H2, P, Small, Pills } from '../components/ui';
import PriceChart from '../components/PriceChart';
import { nowIso, nowIsoMinute, todayKey, labelDay, SUPPLIERS, allIn } from '../lib';
import { makePlan, DEFAULT_PROFILE, type Profile, type Need, type Plan, type Window } from '../planner';
import { load, loadList, save, type LedgerEntry } from '../store';
import { C } from '../theme';

const TZ = 'Europe/Amsterdam';
const fmtTime = (ms: number) => new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
const fmtDay = (ms: number) => new Intl.DateTimeFormat('nl-NL', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(ms));
const eur = (v: number) => `€ ${v.toFixed(2).replace('.', ',')}`;

type DeadlineChoice = 'tomorrow7' | 'tonight23' | 'custom';

function deadlineIso(choice: DeadlineChoice, customDay: number, customHour: number): string {
  // Build an Amsterdam-local ISO prefix "YYYY-MM-DDTHH:00" comparable with forecast hour strings.
  const now = nowIso(); // "YYYY-MM-DDTHH"
  if (choice === 'tomorrow7') return `${todayKey(1)}T07:00`;
  if (choice === 'tonight23') {
    const today = todayKey(0);
    return parseInt(now.slice(11, 13), 10) < 23 ? `${today}T23:00` : `${todayKey(1)}T23:00`;
  }
  return `${todayKey(customDay)}T${String(customHour).padStart(2, '0')}:00`;
}

export default function PlanScreen({ data }: { data: Forecast }) {
  const [profile, setProfile] = useState<Profile>(() => load('wattnu.profile', DEFAULT_PROFILE));
  const [onboarded, setOnboarded] = useState<boolean>(() => load('wattnu.onboarded', { v: false }).v);
  const [showProfile, setShowProfile] = useState(!onboarded);
  const [choice, setChoice] = useState<DeadlineChoice>('tomorrow7');
  const [customDay, setCustomDay] = useState(1);
  const [customHour, setCustomHour] = useState(7);
  const [need, setNeed] = useState<Need>({ mode: 'full', socNow: 40, socTarget: 80, km: 60, kwh: 30 });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>(() => loadList<LedgerEntry>('wattnu.ledger'));

  useEffect(() => { save('wattnu.profile', profile); }, [profile]);
  useEffect(() => { save('wattnu.ledger', ledger); }, [ledger]);

  const dl = deadlineIso(choice, customDay, customHour);
  // Deadline in epoch ms, interpreted in Amsterdam time via the offset carried by the forecast hours.
  const dlMs = useMemo(() => {
    const exact = data.hours.find((h) => h.time.startsWith(dl));
    if (exact) return new Date(exact.time).getTime();
    const sameDay = data.hours.find((h) => h.time.startsWith(dl.slice(0, 10)));
    return new Date(`${dl}:00${sameDay ? sameDay.time.slice(19) : '+02:00'}`).getTime();
  }, [data, dl]);
  const totalRealised = ledger.reduce((s, e) => s + (e.realisedSaving ?? 0), 0);

  const go = () => {
    const p = makePlan(data.hours, nowIsoMinute(), dl, need, profile, data.quarters);
    setPlan(p);
    if (p.feasible) {
      const entry: LedgerEntry = {
        id: Math.random().toString(36).slice(2, 8), createdAt: new Date().toISOString(),
        deadlineMs: dlMs, needKwh: p.needKwh, supplier: profile.supplier,
        plannedCost: p.cost, naiveCost: p.naiveCost, plannedSaving: p.saving, containsForecast: p.containsForecast,
        windows: p.windows.map((w) => ({ startMs: w.startMs, endMs: w.endMs, kwh: w.kwh })), status: 'planned', realisedSaving: null,
      };
      // one open plan per deadline: replace an earlier unplanned entry for the same deadline
      setLedger((l) => [entry, ...l.filter((e) => !(e.status === 'planned' && Math.abs(e.deadlineMs - entry.deadlineMs) < 3600000))].slice(0, 100));
    }
  };
  const confirm = (id: string, charged: boolean) =>
    setLedger((l) => l.map((e) => (e.id === id ? { ...e, status: charged ? 'charged' : 'skipped', realisedSaving: charged ? e.plannedSaving : 0 } : e)));

  const chartHours = useMemo(() => data.hours.filter((h) => h.time.slice(0, 13) >= nowIso().slice(0, 13) && h.time < dl), [data, dl]);
  const highlights = useMemo(() => {
    if (!plan?.feasible) return [];
    const idx = new Map(chartHours.map((h, i) => [h.time, i]));
    const seen = new Set<number>();
    for (const h of plan.hours) { const i = idx.get(h.time.slice(0, 13) + h.time.slice(13).replace(/:\d\d:\d\d/, ':00:00')); if (i != null) seen.add(i); }
    return [...seen].map((i) => ({ start: i, end: i + 1 }));
  }, [plan, chartHours]);

  return (
    <View>
      <View style={styles.top}>
        <View style={{ flex: 1 }}>
          <H1>Laadplan</H1>
          <P muted>Zeg wanneer je auto klaar moet zijn, wij kiezen de goedkoopste uren.</P>
        </View>
        <View style={styles.saved}><Text style={styles.savedL}>bespaard</Text><Text style={styles.savedV}>{eur(totalRealised)}</Text></View>
      </View>

      <Card style={{ marginTop: 14 }}>
        <H2>Wanneer moet je auto klaar zijn?</H2>
        <Pills options={[{ v: 'tomorrow7', l: 'Morgen 07:00' }, { v: 'tonight23', l: 'Vanavond 23:00' }, { v: 'custom', l: 'Anders' }]} value={choice} onChange={setChoice} />
        {choice === 'custom' && (
          <View>
            <Pills label="Dag" options={[0, 1, 2, 3].map((d) => ({ v: d, l: d === 0 ? 'vandaag' : d === 1 ? 'morgen' : labelDay(todayKey(d) + 'T12:00:00') }))} value={customDay} onChange={setCustomDay} />
            <Pills label="Uur" options={[5, 6, 7, 8, 9, 12, 17, 20, 23].map((h) => ({ v: h, l: `${h}:00` }))} value={customHour} onChange={setCustomHour} />
          </View>
        )}

        <H2>Hoeveel wil je laden?</H2>
        <Pills options={[{ v: 'full', l: 'Vol' }, { v: 'target', l: 'Tot 80%' }, { v: 'km', l: 'Aantal km' }, { v: 'kwh', l: 'kWh' }]} value={need.mode} onChange={(m) => setNeed({ ...need, mode: m })} />
        {(need.mode === 'full' || need.mode === 'target') && (
          <SocSlider label="Accu nu" value={need.socNow} onChange={(v) => setNeed({ ...need, socNow: v })} />
        )}
        {need.mode === 'target' && (
          <SocSlider label="Laden tot" value={need.socTarget} min={10} onChange={(v) => setNeed({ ...need, socTarget: v })} />
        )}
        {need.mode === 'km' && <NumField label="Kilometers nodig" value={need.km} onChange={(v) => setNeed({ ...need, km: v })} />}
        {need.mode === 'kwh' && <NumField label="kWh" value={need.kwh} onChange={(v) => setNeed({ ...need, kwh: v })} />}

        <Pressable style={styles.cta} onPress={go}><Text style={styles.ctaText}>Maak mijn laadplan</Text></Pressable>
        <Small>Op basis van {SUPPLIERS[profile.supplier]?.name ?? profile.supplier}, {profile.batteryKwh} kWh accu, {profile.chargeKw} kW laden. Aanpassen onder "Auto en contract" hieronder.</Small>
      </Card>

      {plan && !plan.feasible && <Card><Text style={styles.err}>{plan.reason}</Text></Card>}

      {plan && plan.feasible && (
        <Card style={styles.result}>
          <Text style={styles.big}>{eur(plan.saving)} bespaard</Text>
          <Text style={styles.bigSub}>{plan.needKwh.toFixed(0)} kWh · {plan.savingPct.toFixed(0)}% goedkoper dan direct laden · kost {eur(plan.cost)} in plaats van {eur(plan.naiveCost)}</Text>
          <Timeline windows={plan.windows} deadlineMs={dlMs} />
          {plan.windows.map((w, i) => (
            <View key={i} style={styles.win}>
              <View style={[styles.dot, w.forecast && styles.dotF]} />
              <Text style={styles.winT}><Text style={{ fontWeight: '700' }}>{fmtDay(w.startMs)} {fmtTime(w.startMs)}</Text> tot {fmtTime(w.endMs)}</Text>
              <Text style={styles.winP}>{w.kwh.toFixed(1)} kWh · {(w.avgPrice * 100).toFixed(1).replace('.', ',')} ct</Text>
            </View>
          ))}
          {plan.containsForecast && <Text style={styles.note}>Open bolletjes zijn voorspelde uren. Prijzen voor die dag komen rond 13:00; plan dan opnieuw voor zekerheid.</Text>}
          {plan.usedKnownInstead && plan.knownAlternative && (
            <Text style={styles.note}>We kozen bekende uren. Een plan op voorspelde uren zou {eur(plan.knownAlternative.saving - plan.saving)} extra kunnen besparen, maar dat verschil valt binnen de onzekerheid van de voorspelling.</Text>
          )}
          {!plan.usedKnownInstead && plan.knownAlternative && (
            <Text style={styles.note}>Alternatief zonder voorspelde uren: {eur(plan.knownAlternative.saving)} bespaard.</Text>
          )}
          {plan.peakWarning && <Text style={[styles.note, styles.noteErr]}>{plan.peakWarning}</Text>}
          <View style={{ marginTop: 12 }}>
            <PriceChart hours={chartHours} transform={(p) => allIn(p, profile.supplier)} mode={chartHours.length > 30 ? 'week' : 'day'} height={160} highlights={highlights} />
          </View>
        </Card>
      )}

      <Card>
        <H2>Mijn besparingen</H2>
        {ledger.length === 0 && <P muted>Nog geen plannen. Na je eerste laadplan verschijnt hier je besparing, en na het laden bevestig je of het gelukt is.</P>}
        {ledger.slice(0, 15).map((e) => (
          <View key={e.id} style={styles.row}>
            <Text style={styles.rowT}><Text style={{ fontWeight: '700' }}>{fmtDay(e.deadlineMs)} {fmtTime(e.deadlineMs)}</Text> · {e.needKwh.toFixed(0)} kWh</Text>
            {e.status === 'planned' ? (
              <View style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
                <Text style={[styles.st, { color: C.muted }]}>{eur(e.plannedSaving)}?</Text>
                <Pressable style={[styles.mini, styles.miniYes]} onPress={() => confirm(e.id, true)}><Text style={{ color: C.accent, fontWeight: '700', fontSize: 12 }}>geladen</Text></Pressable>
                <Pressable style={styles.mini} onPress={() => confirm(e.id, false)}><Text style={{ color: C.ink, fontSize: 12 }}>niet</Text></Pressable>
              </View>
            ) : e.status === 'charged' ? (
              <Text style={[styles.st, { color: C.accent }]}>✓ {eur(e.realisedSaving ?? 0)}</Text>
            ) : (
              <Text style={[styles.st, { color: C.muted }]}>overgeslagen</Text>
            )}
          </View>
        ))}
      </Card>

      <Card>
        <Pressable onPress={() => setShowProfile(!showProfile)} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <H2>Auto en contract</H2><Text style={{ color: C.muted }}>{showProfile ? '▾' : '▸'}</Text>
        </Pressable>
        {showProfile && (
          <View>
            <Pills label="Leverancier" options={Object.entries(SUPPLIERS).map(([k, v]) => ({ v: k, l: v.name }))} value={profile.supplier} onChange={(v) => setProfile({ ...profile, supplier: v })} />
            <View style={styles.grid}>
              <NumField label="Accu (kWh)" value={profile.batteryKwh} onChange={(v) => setProfile({ ...profile, batteryKwh: v })} />
              <NumField label="Verbruik (kWh/100 km)" value={profile.kwhPer100km} onChange={(v) => setProfile({ ...profile, kwhPer100km: v })} />
              <NumField label="Laadvermogen (kW)" value={profile.chargeKw} onChange={(v) => setProfile({ ...profile, chargeKw: v })} />
              <NumField label="Aansluiting (kW)" value={profile.connectionKw} onChange={(v) => setProfile({ ...profile, connectionKw: v })} />
            </View>
            <Pills label="Kwartierplanning (geavanceerd)" options={[{ v: 'no', l: 'Uit' }, { v: 'yes', l: 'Aan' }]} value={profile.quarterPlanning ? 'yes' : 'no'} onChange={(v) => setProfile({ ...profile, quarterPlanning: v === 'yes' })} />
            {profile.quarterPlanning && <Small>Plant op de echte kwartierprijzen van vandaag en morgen; latere dagen blijven per uur. Alleen zinvol als je leverancier per kwartier afrekent (Tibber, ANWB Energie).</Small>}
            <Pills label="Zonnepanelen" options={[{ v: 'no', l: 'Nee' }, { v: 'yes', l: 'Ja' }]} value={profile.hasSolar ? 'yes' : 'no'} onChange={(v) => setProfile({ ...profile, hasSolar: v === 'yes' })} />
            {profile.hasSolar && <Small>Salderen geldt nog tot en met 2026. Vanaf 1 januari 2027 nemen we ook je terugleverprijs mee in het plan.</Small>}
            <Pressable style={[styles.cta, { marginTop: 12 }]} onPress={() => { save('wattnu.onboarded', { v: true }); setOnboarded(true); setShowProfile(false); }}><Text style={styles.ctaText}>Opslaan</Text></Pressable>
            <Small>Wordt alleen op dit apparaat bewaard. Laadvermogen: 1-fase 16A = 3,7 kW, 3-fase 16A = 11 kW, 3x25A aansluiting = 17,3 kW.</Small>
          </View>
        )}
      </Card>
    </View>
  );
}

function SocSlider({ label, value, onChange, min = 0 }: { label: string; value: number; onChange: (v: number) => void; min?: number }) {
  return (
    <View style={{ marginVertical: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Text style={{ color: C.muted, fontSize: 13, width: 70 }}>{label}</Text>
        <Text style={{ fontSize: 26, fontWeight: '800', color: C.ink, width: 74 }}>{value}<Text style={{ fontSize: 14, color: C.muted }}>%</Text></Text>
        <Slider style={{ flex: 1, height: 36 }} minimumValue={min} maximumValue={100} step={5} value={value}
          minimumTrackTintColor={C.accent} maximumTrackTintColor={C.line} thumbTintColor={C.accent} onValueChange={(v) => onChange(Math.round(v))} />
      </View>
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

function NumField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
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
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  saved: { alignItems: 'flex-end', paddingTop: 6 },
  savedL: { fontSize: 11, color: C.muted },
  savedV: { fontSize: 18, fontWeight: '800', color: C.accent },
  cta: { backgroundColor: C.ink, borderRadius: 12, paddingVertical: 14, alignItems: 'center', marginTop: 16, marginBottom: 8 },
  ctaText: { color: '#fff', fontWeight: '700', fontSize: 16 },
  err: { color: C.warn, fontSize: 15, lineHeight: 22 },
  result: { backgroundColor: '#F2FAF5' },
  big: { fontSize: 34, fontWeight: '800', color: C.accent, letterSpacing: -0.5 },
  bigSub: { color: C.muted, fontSize: 13, marginTop: 4, lineHeight: 18 },
  tl: { height: 30, backgroundColor: '#E6EBE7', borderRadius: 8, overflow: 'hidden', position: 'relative' },
  tlSeg: { position: 'absolute', top: 0, bottom: 0, backgroundColor: C.accent, borderRadius: 4 },
  tlSegF: { backgroundColor: C.forecast },
  win: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: C.line },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.accent },
  dotF: { backgroundColor: '#fff', borderWidth: 2.5, borderColor: C.forecast },
  winT: { flex: 1, fontSize: 14, color: C.ink },
  winP: { fontSize: 12, color: C.muted },
  note: { marginTop: 10, fontSize: 13, color: '#8A5A00', backgroundColor: '#FDF3E3', borderRadius: 8, padding: 10, lineHeight: 18 },
  noteErr: { color: C.warn, backgroundColor: C.warnSoft },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 9, borderTopWidth: 1, borderTopColor: C.line, gap: 8 },
  rowT: { flex: 1, fontSize: 14, color: C.ink },
  st: { fontSize: 13, fontWeight: '700' },
  mini: { borderWidth: 1, borderColor: C.line, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  miniYes: { borderColor: C.accent },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 6 },
  field: { flexBasis: '47%', flexGrow: 1, marginTop: 6 },
  fieldL: { fontSize: 12, color: C.muted, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, fontWeight: '600', color: C.ink, backgroundColor: '#fff' },
});
