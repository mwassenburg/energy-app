import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Forecast } from '../types';
import { Card, H2, Small } from './ui';
import { labelDay, nowIsoMinute, todayKey } from '../lib';
import { useSettings } from '../settings';
import { C } from '../theme';

const ct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} ct`;
// Vaste momenten waarop de app nieuwe cijfers krijgt (backlog 12 en D10): 06:30 nieuw weer, 13:15 de echte
// prijzen van morgen, 18:30 nieuw weer.
const UPDATES: { hm: string; what: string }[] = [
  { hm: '06:30', what: 'nieuwe weersverwachting' },
  { hm: '13:15', what: 'de echte prijzen van morgen' },
  { hm: '18:30', what: 'nieuwe weersverwachting' },
];

/** Backlog 24: hoe ver de voorspelling vooruit kijkt, wanneer hij wordt bijgewerkt en welke dag het goedkoopst is. */
export default function ForecastInfo({ data, transform }: { data: Forecast; transform: (p: number) => number }) {
  const { simple } = useSettings();
  const today = todayKey(0);
  const lastEpex = [...data.hours].reverse().find((h) => h.source === 'epex');
  const last = data.hours[data.hours.length - 1];
  if (!last) return null;
  const nDays = [...new Set(data.hours.map((h) => h.time.slice(0, 10)))].filter((k) => k >= today).length;
  const nowHm = nowIsoMinute().slice(11, 16);
  const next = UPDATES.find((u) => u.hm > nowHm);
  const nextLine = next ? `vandaag rond ${next.hm}, met ${next.what}` : `morgen rond ${UPDATES[0].hm}, met ${UPDATES[0].what}`;
  const days = data.days.filter((d) => d.date >= today);
  const cheapest = days.length ? days.reduce((a, b) => (transform(b.mean) < transform(a.mean) ? b : a)) : null;
  return (
    <Card testID="forecast-info">
      <H2>Prijsvoorspelling</H2>
      <View style={styles.row}><Text style={styles.k}>Zeker</Text><Text style={styles.v}>{lastEpex ? `tot en met ${labelDay(lastEpex.time, true)}` : 'nog niets'}</Text></View>
      <View style={styles.row}><Text style={styles.k}>Verwacht</Text><Text style={styles.v}>tot en met {labelDay(last.time, true)} ({Math.max(0, nDays - 1)} dagen vooruit)</Text></View>
      <View style={styles.row}><Text style={styles.k}>Volgende update</Text><Text style={styles.v}>{nextLine}</Text></View>
      {cheapest && <View style={styles.row}><Text style={styles.k}>Goedkoopste dag</Text><Text style={[styles.v, { color: C.accent, fontWeight: '700' }]}>{labelDay(cheapest.date + 'T12:00:00', true)}, gem. {ct(transform(cheapest.mean))}</Text></View>}
      {!simple && <Small>De echte beursprijzen voor morgen komen elke dag rond 13:00; de dagen daarna rekent WattNu uit met de nieuwste weersverwachting.</Small>}
    </Card>
  );
}

/**
 * Backlog 23: twee korte regels onder de grafiek: de prijs van nu (of het daggemiddelde voor een andere dag)
 * en het dal: het langste aaneengesloten stuk onder het daggemiddelde, met de gemiddelde prijs daarin.
 */
export function TwoLines({ hours, transform, isToday }: { hours: { time: string; price: number }[]; transform: (p: number) => number; isToday: boolean }) {
  const { simple } = useSettings();
  if (hours.length < 6) return null;
  const vals = hours.map((h) => transform(h.price));
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const hh = (iso: string) => iso.slice(11, 16);
  const end = (iso: string) => `${String((parseInt(iso.slice(11, 13), 10) + 1) % 24).padStart(2, '0')}:00`;
  const nowH = nowIsoMinute().slice(0, 13);
  const cur = isToday ? hours.find((h) => h.time.slice(0, 13) === nowH) : null;
  let best: { i: number; n: number } | null = null;
  for (let i = 0; i < vals.length; i++) {
    if (vals[i] >= mean) continue;
    let j = i; while (j + 1 < vals.length && vals[j + 1] < mean) j++;
    if (!best || j - i > best.n - 1) best = { i, n: j - i + 1 };
    i = j;
  }
  const dalMean = best ? vals.slice(best.i, best.i + best.n).reduce((a, b) => a + b, 0) / best.n : null;
  return (
    <View style={styles.two} testID="two-lines">
      <Text style={[styles.line, simple && styles.lineBig]}>
        {cur ? <>Nu ({hh(cur.time)} tot {end(cur.time)}): <Text style={styles.b}>{ct(transform(cur.price))}</Text></> : <>Gemiddeld deze dag: <Text style={styles.b}>{ct(mean)}</Text></>}
      </Text>
      {best && dalMean != null && (
        <Text style={[styles.line, simple && styles.lineBig]}>
          Dal: {hh(hours[best.i].time)} tot {end(hours[best.i + best.n - 1].time)}, gemiddeld <Text style={[styles.b, { color: C.accent }]}>{ct(dalMean)}</Text>
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 10, paddingVertical: 6, borderTopWidth: 1, borderTopColor: C.line },
  k: { fontSize: 14, color: C.muted, flexShrink: 0 },
  v: { fontSize: 14, color: C.ink, textAlign: 'right', flexShrink: 1 },
  two: { marginTop: 8, gap: 2 },
  line: { fontSize: 14, color: C.ink, lineHeight: 20 },
  lineBig: { fontSize: 16, lineHeight: 23 },
  b: { fontWeight: '700' },
});
