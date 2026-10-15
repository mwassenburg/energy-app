import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Forecast } from '../types';
import { Card, H1, P, Small } from '../components/ui';
import { fmt, hourOf, labelDay } from '../lib';
import { C } from '../theme';

export default function DaysScreen({ data, transform, embedded }: { data: Forecast; transform: (p: number) => number; embedded?: boolean }) {
  const max = Math.max(...data.days.map((d) => transform(d.max)));
  return (
    <View>
      {!embedded && <H1>Per dag, komende week</H1>}
      {!embedded && <P muted>Gemiddelde, laagste en hoogste prijs per dag, met het goedkoopste 3-uursvenster.</P>}
      <View style={{ height: 14 }} />
      {data.days.map((d) => {
        const known = data.hours.filter((h) => h.time.startsWith(d.date));
        const isForecast = known.some((h) => h.source === 'forecast');
        const lo = transform(d.min), hi = transform(d.max), mean = transform(d.mean);
        return (
          <Card key={d.date}>
            <View style={styles.head}>
              <Text style={styles.day}>{labelDay(d.date + 'T12:00:00', true)}</Text>
              <Text style={[styles.badge, (d.confidence ?? (isForecast ? 'vrij zeker' : 'zeker')) === 'zeker' ? styles.badgeE : d.confidence === 'onzeker' ? styles.badgeU : styles.badgeF]}>{d.confidence ?? (isForecast ? 'verwacht' : 'zeker')}</Text>
            </View>
            <View style={styles.barWrap}>
              <View style={[styles.bar, { left: `${Math.max(0, lo) / max * 100}%`, width: `${Math.max(2, (hi - Math.max(0, lo)) / max * 100)}%` }]} />
              <View style={[styles.mark, { left: `${Math.max(0, mean) / max * 100}%` }]} />
            </View>
            <View style={styles.stats}>
              <Text style={styles.s}><Text style={styles.k}>gem.</Text> {fmt(mean, 3)}</Text>
              <Text style={styles.s}><Text style={styles.k}>min</Text> <Text style={{ color: C.accent }}>{fmt(lo, 3)}</Text></Text>
              <Text style={styles.s}><Text style={styles.k}>max</Text> <Text style={{ color: C.warn }}>{fmt(hi, 3)}</Text></Text>
            </View>
            {d.cheapest_3h_start && (
              <P>Goedkoopste 3 uur: {hourOf(d.cheapest_3h_start)}:00 tot {(hourOf(d.cheapest_3h_start) + 3) % 24}:00</P>
            )}
            {d.parts && d.parts.length ? (
              <View style={styles.parts}>
                {d.parts.map((p) => {
                  // Afwijking in de gekozen prijs (beurs of jouw prijs), niet in de kale beursprijs.
                  const delta = transform(d.mean + p.delta) - transform(d.mean);
                  return (
                  <View key={p.part} style={styles.partRow}>
                    <Text style={[styles.partDelta, p.verdict === 'lager' && { color: C.accent }, p.verdict === 'hoger' && { color: C.warn }]}>
                      {p.verdict === 'gemiddeld' ? '≈' : `${delta < 0 ? '−' : '+'}${(Math.abs(delta) * 100).toFixed(1).replace('.', ',')} ct`}
                    </Text>
                    <Text style={styles.partText}>{p.text}</Text>
                  </View>
                  );
                })}
                {d.explanation !== 'Een gemiddelde dag qua vraag en weer.' && <Small>{d.explanation}</Small>}
              </View>
            ) : (
              <Small>{d.explanation}</Small>
            )}
          </Card>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  day: { fontSize: 16, fontWeight: '700', color: C.ink, textTransform: 'capitalize' },
  badge: { fontSize: 11, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' },
  badgeE: { backgroundColor: C.accentSoft, color: C.accent },
  badgeF: { backgroundColor: '#EEF1EC', color: C.muted },
  badgeU: { backgroundColor: C.warnSoft, color: C.warn },
  barWrap: { height: 10, backgroundColor: '#EEF1EC', borderRadius: 5, marginVertical: 6, position: 'relative' },
  bar: { position: 'absolute', top: 0, height: 10, backgroundColor: C.forecast, borderRadius: 5 },
  mark: { position: 'absolute', top: -2, width: 3, height: 14, backgroundColor: C.ink, borderRadius: 2 },
  stats: { flexDirection: 'row', gap: 16, marginBottom: 6 },
  s: { fontSize: 14, color: C.ink, fontWeight: '600' },
  k: { color: C.muted, fontWeight: '400' },
  parts: { marginTop: 4, gap: 2 },
  partRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  partDelta: { width: 58, fontSize: 13, fontWeight: '700', color: C.muted, textAlign: 'right', fontVariant: ['tabular-nums'] },
  partText: { flex: 1, fontSize: 13, color: C.ink, lineHeight: 18 },
});
