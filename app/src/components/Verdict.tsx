import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Hour } from '../types';
import { fmt, hourOf, nowIso, labelDay, dateKey, cheapestWindow } from '../lib';
import { C } from '../theme';

/** Answer-first card: is it cheap or expensive right now, and when is the cheapest moment. */
export default function Verdict({ hours, transform, scope }: { hours: Hour[]; transform: (p: number) => number; scope: 'today' | 'week' }) {
  const now = nowIso();
  const todayKey = now.slice(0, 10);
  const today = hours.filter((h) => h.time.startsWith(todayKey));
  const cur = hours.find((h) => h.time.slice(0, 13) === now);
  if (!cur || today.length < 6) return null;
  const vals = today.map((h) => transform(h.price)).sort((a, b) => a - b);
  const v = transform(cur.price);
  const p33 = vals[Math.floor(vals.length * 0.33)], p66 = vals[Math.floor(vals.length * 0.66)];
  const tone: 'good' | 'mid' | 'bad' = v <= p33 ? 'good' : v >= p66 ? 'bad' : 'mid';
  const word = tone === 'good' ? 'goedkoop' : tone === 'bad' ? 'duur' : 'gemiddeld';

  const upcoming = hours.filter((h) => h.time.slice(0, 13) >= now && (scope === 'today' ? h.time.startsWith(todayKey) : true));
  const cw = cheapestWindow(upcoming, 3);
  const start = cw ? upcoming[cw.start] : null;
  let when = '';
  if (start) {
    const waitH = cw!.start;
    const sameDay = dateKey(start.time) === todayKey;
    const range = `${hourOf(start.time)} tot ${(hourOf(start.time) + 3) % 24} uur`;
    if (waitH === 0) when = `Nu is het goedkoopste moment${scope === 'week' ? ' van de week' : ' van vandaag'}, nog ${3} uur lang.`;
    else if (sameDay) when = `Goedkoopste moment vandaag: ${range} (over ${waitH} uur).`;
    else when = `Goedkoopste moment ${scope === 'week' ? 'deze week' : 'morgen'}: ${labelDay(start.time, true)} ${range}.`;
  }
  return (
    <View style={[styles.card, tone === 'good' && styles.good, tone === 'bad' && styles.bad]}>
      <Text style={styles.line1}>
        <Text style={{ color: tone === 'good' ? C.accent : tone === 'bad' ? C.warn : C.muted }}>● </Text>
        Nu {word} · {fmt(v)} per kWh
      </Text>
      {!!when && <Text style={styles.line2}>{when}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 14, padding: 16, backgroundColor: '#EEF1EC', marginTop: 14, marginBottom: 14, borderWidth: 1, borderColor: C.line },
  good: { backgroundColor: C.accentSoft, borderColor: '#BFE0CD' },
  bad: { backgroundColor: C.warnSoft, borderColor: '#F1C4B8' },
  line1: { fontSize: 20, fontWeight: '800', color: C.ink, letterSpacing: -0.3 },
  line2: { fontSize: 15, color: C.ink, marginTop: 6, lineHeight: 21 },
});
