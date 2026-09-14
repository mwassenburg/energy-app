import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import type { Forecast } from '../types';
import { Card, H1, H2, P, Small, Pills, Stat } from '../components/ui';
import { fmt, labelDay, labelFull, hourOf } from '../lib';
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
  const mae = data.meta.holdout_mae;
  const years = Object.entries(records.year as Record<string, number>);
  const neg = records.negative_hours_per_year as Record<string, number>;
  const maxY = Math.max(...years.map(([, v]) => v));

  return (
    <View>
      <H1>Records en uitleg</H1>
      <P muted>Kale stroomprijs (EPEX) sinds {records.since.slice(0, 4)}, bijgewerkt {labelDay(records.updated + 'T12:00:00')}.</P>

      <Card style={{ marginTop: 14 }}>
        <H2>Records</H2>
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
            <Small>Gemiddelde kale uurprijs per jaar en het aantal uren met een negatieve prijs.</Small>
          </View>
        )}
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

      <Small>Kale marktprijs (EPEX), exclusief belastingen en leveringskosten. Aan deze voorspelling kunnen geen rechten worden ontleend. Data: EPEX via energy-charts.info (CC BY 4.0), weer via Open-Meteo.</Small>
      <View style={{ height: 30 }} />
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
