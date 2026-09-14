import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import type { Forecast, Score } from '../types';
import { Card, H1, H2, P, Small, Pills, Stat } from '../components/ui';
import { fmt, labelDay, labelFull, hourOf, SUPPLIERS, SUPPLIER_OPTIONS, SUPPLIERS_UPDATED } from '../lib';
import { useSettings, QUARTER_SUPPLIERS, DEFAULT_ROUTINE, type Level } from '../settings';
import { CarFields, SolarFields } from '../components/CarFields';
import { pushSupported, isIosNotInstalled, enablePush, disablePush } from '../push';
import { C } from '../theme';

const records = require('../../assets/records.json');

const FAQ: { q: string; a: string }[] = [
  { q: 'Wanneer is stroom deze week het goedkoopst?', a: 'Het goedkoopste venster van komende week staat op het tabblad Week groen gemarkeerd. Kies 1 tot 24 uur: voor een EV-laadbeurt past 3 uur meestal precies, een wasmachine heeft aan 2 uur genoeg en een warmtepomp-opwarmcyclus zit beter bij 5 uur.' },
  { q: 'Wat is een dynamisch energiecontract?', a: 'Je betaalt elk uur de EPEX day-ahead marktprijs. Die wordt elke dag rond 13:00 gepubliceerd voor alle uren van de volgende dag. Op zonnige weekendmiddagen kan de prijs naar nul of eronder, op windstille winteravonden richting 40 cent. Boven die kale prijs komen energiebelasting, leveranciersopslag en btw.' },
  { q: 'Wat betaal ik echt per kWh?', a: 'De all-in prijs: kale marktprijs plus leveranciersopslag (2 tot 3 cent), energiebelasting (€0,0916 per kWh in 2026) en daarover 21% btw. Zet de schakelaar bovenin op All-in en kies je leverancier. Een kale prijs van 5 cent wordt zo ongeveer 20 cent all-in.' },
  { q: 'Hoe werkt de voorspelling?', a: 'Een gradient-boosting model per dag vooruit (1 tot 7), dagelijks hertraind op ruim tien jaar EPEX-prijzen met extra gewicht voor recente maanden. Inputs: weersverwachting (wind op 100 m, zoninstraling, temperatuur, bewolking) op vijf plekken in NL, de Noordzee en Duitsland, zonnestand, feestdagen in NL, DE, BE en FR, en het prijsprofiel van de laatste dagen en weken. Een zelflerende correctielaag haalt de systematische fout per uur en dagtype van de laatste 7 dagen eruit.' },
  { q: 'Hoe nauwkeurig is dat?', a: 'We meten het dagelijks tegen de echte EPEX-prijzen: het aandeel uren binnen 5 cent, of de richting per uur klopt, of het goedkoopste 3-uurs venster precies goed zat en hoeveel uur we er gemiddeld naast zitten. De cijfers staan hieronder onder Trefzekerheid.' },
  { q: 'Waarom worden prijzen soms negatief?', a: 'Bij overschot: als wind, zon en basislast samen meer produceren dan het net kwijt kan, dalen prijzen door nul en betalen producenten om hun stroom kwijt te raken. Dat gebeurt vooral op zonnige weekendmiddagen en feestdagen in de buurlanden, en het komt elk jaar vaker voor.' },
  { q: 'Welke leveranciers hebben dynamische tarieven?', a: 'Onder andere Tibber, Frank Energie, Zonneplan, EnergyZero, ANWB Energie en NextEnergy. Ze volgen allemaal dezelfde EPEX-prijs; het verschil zit in de opslag per kWh en de vaste maandbijdrage. Deze app is leverancier-onafhankelijk.' },
];

export default function MoreScreen({ data, transform }: { data: Forecast; transform: (p: number) => number }) {
  const [tab, setTab] = useState<'hour' | 'day' | 'year'>('hour');
  const [open, setOpen] = useState<number | null>(null);
  const [section, setSection] = useState<'settings' | 'records' | 'track' | 'faq' | null>('settings');
  const mae = data.meta.holdout_mae;
  const years = Object.entries(records.year as Record<string, number>);
  const neg = records.negative_hours_per_year as Record<string, number>;
  const maxY = Math.max(...years.map(([, v]) => v));

  return (
    <View>
      <H1>Meer</H1>
      <P muted>Instellingen, records, hoe goed we voorspellen en uitleg.</P>

      <Card style={{ marginTop: 14 }}>
        <Pressable onPress={() => setSection(section === 'settings' ? null : 'settings')} style={styles.secHead}><H2>Mijn instellingen</H2><Text style={styles.chev}>{section === 'settings' ? '▾' : '▸'}</Text></Pressable>
        {section === 'settings' && <SettingsPanel />}
      </Card>

      <Card>
        <H2>Records</H2>
        <Small>Beursprijs sinds {records.since.slice(0, 4)}, bijgewerkt {labelDay(records.updated + 'T12:00:00')}.</Small>
        <Pills options={[{ v: 'hour', l: 'Uur' }, { v: 'day', l: 'Dag' }, { v: 'year', l: 'Jaar' }]} value={tab} onChange={setTab} />
        {tab === 'hour' && (
          <View style={styles.grid}>
            <Rec title="Goedkoopste uur ooit" v={records.hour.cheapest_ever.price} when={`${labelFull(records.hour.cheapest_ever.time)}, ${hourOf(records.hour.cheapest_ever.time)}:00`} tone="good" />
            <Rec title="Duurste uur ooit" v={records.hour.priciest_ever.price} when={`${labelFull(records.hour.priciest_ever.time)}, ${hourOf(records.hour.priciest_ever.time)}:00`} tone="bad" />
            <Rec title="Goedkoopste uur dit jaar" v={records.hour.cheapest_year.price} when={`${labelFull(records.hour.cheapest_year.time)}, ${hourOf(records.hour.cheapest_year.time)}:00`} tone="good" />
            <Rec title="Duurste uur dit jaar" v={records.hour.priciest_year.price} when={`${labelFull(records.hour.priciest_year.time)}, ${hourOf(records.hour.priciest_year.time)}:00`} tone="bad" />
          </View>
        )}
        {tab === 'day' && (
          <View style={styles.grid}>
            <Rec title="Goedkoopste dag ooit" v={records.day.cheapest_ever.price} when={labelFull(records.day.cheapest_ever.date + 'T12:00:00')} tone="good" />
            <Rec title="Duurste dag ooit" v={records.day.priciest_ever.price} when={labelFull(records.day.priciest_ever.date + 'T12:00:00')} tone="bad" />
            <Rec title="Goedkoopste dag dit jaar" v={records.day.cheapest_year.price} when={labelFull(records.day.cheapest_year.date + 'T12:00:00')} tone="good" />
            <Rec title="Duurste dag dit jaar" v={records.day.priciest_year.price} when={labelFull(records.day.priciest_year.date + 'T12:00:00')} tone="bad" />
          </View>
        )}
        {tab === 'year' && (
          <View>
            {years.map(([y, v]) => (
              <View key={y} style={styles.yrow}>
                <Text style={styles.yl}>{y}</Text>
                <View style={styles.ybarWrap}><View style={[styles.ybar, { width: `${(v / maxY) * 100}%` }]} /></View>
                <Text style={styles.yv}>{fmt(v, 3)}</Text>
                <Text style={styles.yn}>{neg[y] ?? 0} u &lt; 0</Text>
              </View>
            ))}
            <Small>Gemiddelde beursprijs per jaar en het aantal uren met een negatieve prijs.</Small>
          </View>
        )}
      </Card>

      <Card>
        <H2>Live: WattNu tegenover WattWanneer</H2>
        <TrackTable data={data} />
      </Card>

      <Card>
        <H2>Trefzekerheid</H2>
        <P muted>Gemiddelde absolute fout per dag vooruit, gemeten in een eerlijke backtest van 98 dagen (juni t/m september 2026) met de weersverwachting van dat moment.</P>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {Object.entries(mae).map(([k, v]) => (
            <Stat key={k} value={`${(v * 100).toFixed(1).replace('.', ',')} ct`} label={`dag +${k}`} />
          ))}
        </View>
        <Small>De live track record (binnen 5 cent, richting, bullseye op het 3-uurs venster) vult zich vanaf de eerste week productie.</Small>
      </Card>

      <Card>
        <H2>Veelgestelde vragen</H2>
        {FAQ.map((f, i) => (
          <Pressable key={i} onPress={() => setOpen(open === i ? null : i)} style={styles.faq}>
            <Text style={styles.q}>{open === i ? '▾' : '▸'} {f.q}</Text>
            {open === i && <P>{f.a}</P>}
          </Pressable>
        ))}
      </Card>

      <Small>Prijzen zijn de Nederlandse day-ahead beursprijs (EPEX). "Jouw prijs" telt energiebelasting, leveranciersopslag en btw erbij; vaste maandkosten niet. Aan de voorspelling kunnen geen rechten worden ontleend. Data: energy-charts.info (CC BY 4.0), EnergyZero, Open-Meteo.</Small>
      <View style={{ height: 30 }} />
    </View>
  );
}

const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
function SettingsPanel() {
  const { s, set, setProfile } = useSettings();
  const p = s.profile;
  const r = s.routine;
  return (
    <View>
      <Pills label="Gebruik" options={[{ v: 'kijken', l: 'Zelf regelen' }, { v: 'plannen', l: 'Met WattNu plannen' }, { v: 'vanzelf', l: 'Vanzelf' }]} value={s.level} onChange={(v) => set({ level: v as Level, hasEV: v !== 'kijken' ? true : s.hasEV, routine: { ...r, enabled: v === 'vanzelf' ? true : r.enabled && v !== 'kijken' } })} />
      <Pills label="Elektrische auto" options={[{ v: 'yes', l: 'Ja' }, { v: 'no', l: 'Nee' }]} value={s.hasEV ? 'yes' : 'no'} onChange={(v) => set({ hasEV: v === 'yes' })} />
      <Pills label="Leverancier" options={[{ v: 'generic', l: 'Anders' }, ...SUPPLIER_OPTIONS]} value={p.supplier} onChange={(v) => setProfile({ supplier: v, quarterPlanning: QUARTER_SUPPLIERS.has(v) })} />
      <Small>Opslag {((SUPPLIERS[p.supplier]?.markup ?? 0) * 100).toFixed(2).replace('.', ',')} ct/kWh ex btw{SUPPLIERS[p.supplier]?.fixed ? `, vast € ${SUPPLIERS[p.supplier].fixed!.toFixed(2).replace('.', ',')} per maand` : ''} (bron overstappen.nl, bijgewerkt {SUPPLIERS_UPDATED}; check je contract).</Small>
      <PushToggle />
      <Pills label="Prijsweergave" options={[{ v: 'allin', l: 'Jouw prijs' }, { v: 'kaal', l: 'Beursprijs (geavanceerd)' }]} value={s.priceBasis} onChange={(v) => set({ priceBasis: v as 'allin' | 'kaal' })} />
      {s.hasEV && (
        <View>
          <Text style={styles.subH}>Auto</Text>
          <CarFields p={p} setProfile={setProfile} />
          <Pills label="Kwartierplanning" options={[{ v: 'no', l: 'Uit' }, { v: 'yes', l: 'Aan' }]} value={p.quarterPlanning ? 'yes' : 'no'} onChange={(v) => setProfile({ quarterPlanning: v === 'yes' })} />
          <Small>Staat automatisch aan bij Tibber en ANWB (kwartierfacturering). Geldt voor vandaag en morgen; latere dagen per uur.</Small>
        </View>
      )}
      <Pills label="Zonnepanelen" options={[{ v: 'no', l: 'Nee' }, { v: 'yes', l: 'Ja' }]} value={p.hasSolar ? 'yes' : 'no'} onChange={(v) => setProfile({ hasSolar: v === 'yes' })} />
      {p.hasSolar && <SolarFields p={p} setProfile={setProfile} />}
      {s.level === 'vanzelf' && (
        <View>
          <Text style={styles.subH}>Routine</Text>
          <Pills label="Aan" options={[{ v: 'yes', l: 'Aan' }, { v: 'no', l: 'Uit' }]} value={r.enabled ? 'yes' : 'no'} onChange={(v) => set({ routine: { ...r, enabled: v === 'yes' } })} />
          <View style={styles.dayRow}>
            {DAYS.map((d, i) => (
              <Pressable key={d} onPress={() => set({ routine: { ...r, days: r.days.map((x, j) => (j === i ? !x : x)) } })} style={[styles.day, r.days[i] && styles.dayOn]}>
                <Text style={[styles.dayT, r.days[i] && { color: '#fff' }]}>{d}</Text>
              </Pressable>
            ))}
          </View>
          <Pills label="Klaar om" options={[5, 6, 7, 8, 9].map((h) => ({ v: h, l: `${h}:00` }))} value={r.hour} onChange={(v) => set({ routine: { ...r, hour: v } })} />
          <Pills label="Laden tot" options={[{ v: 'full', l: 'Vol' }, { v: 'target', l: `${r.socTarget}%` }]} value={r.mode} onChange={(v) => set({ routine: { ...r, mode: v as 'full' | 'target' } })} />
          <Pills label="Accu bij thuiskomst (aanname)" options={[20, 30, 40, 50, 60].map((v) => ({ v, l: `${v}%` }))} value={r.socAssumed} onChange={(v) => set({ routine: { ...r, socAssumed: v } })} />
          <Small>WattNu plant elke dag het volgende routine-moment. Op Laadplan kun je de accustand van dat moment corrigeren.</Small>
        </View>
      )}
      <Pressable onPress={() => set({ onboarded: false })} style={{ marginTop: 12 }}><Text style={styles.link}>Onboarding opnieuw doorlopen ›</Text></Pressable>
      <Small>Instellingen worden alleen op dit apparaat bewaard.</Small>
    </View>
  );
}

function PushToggle() {
  const { s, set } = useSettings();
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = pushSupported();
  const toggle = async (v: string) => {
    setBusy(true); setMsg(null);
    try {
      if (v === 'yes') { await enablePush(s); set({ push: true }); setMsg('Aan. Elke dag rond 15:00, na de publicatie van de prijzen van morgen, krijg je één melding.'); }
      else { await disablePush(); set({ push: false }); }
    } catch (e: any) { setMsg(e?.message ?? 'Mislukt.'); }
    finally { setBusy(false); }
  };
  return (
    <View>
      <Pills label="Meldingen" options={[{ v: 'yes', l: busy ? 'Even…' : 'Aan' }, { v: 'no', l: 'Uit' }]} value={s.push ? 'yes' : 'no'} onChange={toggle} />
      {!supported && <Small>Meldingen werken in deze browser niet. {isIosNotInstalled() ? 'Op iPhone: zet WattNu eerst op je beginscherm (Delen › Zet op beginscherm) en open hem van daaruit.' : 'Gebruik Chrome of Edge, of installeer de app op je beginscherm.'}</Small>}
      {supported && !msg && <Small>{s.hasEV && s.routine.enabled ? 'Eén melding per dag met je laadplan voor de routine en de tijd voor je autotimer.' : 'Eén melding per dag met het goedkoopste en duurste venster van morgen, in jouw prijs.'}</Small>}
      {msg && <Small>{msg}</Small>}
    </View>
  );
}

function pct(v?: number) { return v == null ? '–' : `${Math.round(v * 100)}%`; }
function ct(v?: number) { return v == null ? '–' : `${(v * 100).toFixed(1).replace('.', ',')} ct`; }
function hrs(v?: number) { return v == null ? '–' : `${v.toFixed(1).replace('.', ',')} u`; }

function TrackTable({ data }: { data: Forecast }) {
  const t = data.track;
  if (!t) return <P muted>Nog geen live meting.</P>;
  const o = t.ours.headline, w = t.wattwanneer_self_reported, s = t.wattwanneer_scored_by_us.headline;
  const rows: { l: string; f: (x?: Score | null) => string; k: keyof Score }[] = [
    { l: 'Gem. fout (MAE)', k: 'mae', f: (x) => ct(x?.mae) },
    { l: 'Binnen 5 cent', k: 'within5', f: (x) => pct(x?.within5) },
    { l: 'Richting correct', k: 'direction', f: (x) => pct(x?.direction) },
    { l: 'Bullseye 3u-venster', k: 'bullseye', f: (x) => pct(x?.bullseye) },
    { l: 'Naast optimaal', k: 'window_dh', f: (x) => hrs(x?.window_dh) },
  ];
  const verdict = t.verdict_apples_to_apples ?? t.verdict_vs_self_reported;
  const label = verdict === 'beter_of_gelijk' ? 'WattNu is beter of gelijk' : verdict === 'gelijkwaardig' ? 'Gelijkwaardig' : verdict === 'slechter' ? 'WattWanneer is beter' : `Meting vult zich: ${t.ours.n_hours}/120 uur`;
  return (
    <View>
      <P muted>Laatste 7 dagen, gemeten tegen de echte EPEX-prijzen. Kolom "WW (ons)" is hun voorspelling, door ons gescoord met dezelfde meetlat.</P>
      <View style={styles.trow}><Text style={[styles.tcell, styles.thead, { flex: 2 }]}></Text><Text style={[styles.tcell, styles.thead]}>WattNu</Text><Text style={[styles.tcell, styles.thead]}>WW (zelf)</Text><Text style={[styles.tcell, styles.thead]}>WW (ons)</Text></View>
      {rows.map((r) => (
        <View key={r.l} style={styles.trow}>
          <Text style={[styles.tcell, { flex: 2 }]}>{r.l}</Text>
          <Text style={[styles.tcell, styles.tbold]}>{r.f(o)}</Text>
          <Text style={styles.tcell}>{r.f(w)}</Text>
          <Text style={styles.tcell}>{r.f(s)}</Text>
        </View>
      ))}
      <Text style={[styles.verdict, verdict === 'slechter' && { color: C.warn }]}>{label}</Text>
      <Small>Bijgewerkt {labelDay(t.generated_at)} {t.generated_at.slice(11, 16)}. WattWanneer-cijfers van wattwanneer.nl{w?.generated_at ? ` (${w.generated_at.slice(0, 16).replace('T', ' ')})` : ''}.</Small>
    </View>
  );
}

function Rec({ title, v, when, tone }: { title: string; v: number; when: string; tone: 'good' | 'bad' }) {
  return (
    <View style={styles.rec}>
      <Text style={styles.recT}>{title}</Text>
      <Text style={[styles.recV, { color: tone === 'good' ? C.accent : C.warn }]}>{fmt(v)}/kWh</Text>
      <Text style={styles.recW}>{when}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  secHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  chev: { color: C.muted, fontSize: 16 },
  subH: { fontSize: 14, fontWeight: '700', color: C.ink, marginTop: 12 },
  dayRow: { flexDirection: 'row', gap: 6, marginVertical: 6 },
  day: { flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: C.line, alignItems: 'center', backgroundColor: C.card },
  dayOn: { backgroundColor: C.accent, borderColor: C.accent },
  dayT: { fontSize: 12, fontWeight: '700', color: C.ink },
  link: { color: C.accent, fontWeight: '700' },
  trow: { flexDirection: 'row', paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: C.line },
  tcell: { flex: 1, fontSize: 13, color: C.ink, textAlign: 'right' },
  thead: { color: C.muted, fontSize: 11, textTransform: 'uppercase' },
  tbold: { fontWeight: '700', color: C.accent },
  verdict: { marginTop: 10, fontSize: 15, fontWeight: '700', color: C.ink },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  rec: { flexBasis: '47%', flexGrow: 1, backgroundColor: C.bg, borderRadius: 10, padding: 12 },
  recT: { fontSize: 12, color: C.muted },
  recV: { fontSize: 22, fontWeight: '700', marginVertical: 2 },
  recW: { fontSize: 12, color: C.ink },
  yrow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  yl: { width: 40, color: C.ink, fontWeight: '600' },
  ybarWrap: { flex: 1, height: 8, backgroundColor: '#EEF1EC', borderRadius: 4 },
  ybar: { height: 8, backgroundColor: C.accent, borderRadius: 4 },
  yv: { width: 60, textAlign: 'right', color: C.ink, fontSize: 13 },
  yn: { width: 64, textAlign: 'right', color: C.muted, fontSize: 12 },
  faq: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.line },
  q: { fontSize: 15, fontWeight: '600', color: C.ink, marginBottom: 4 },
});
