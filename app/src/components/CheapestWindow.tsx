import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Hour } from '../types';
import { Card, Pills } from './ui';
import { hourOf, labelDay, dateKey, nowIso } from '../lib';
import { C } from '../theme';
import { useSettings } from '../settings';

export const WINDOW_OPTIONS = [1, 2, 3, 4, 5, 10];
const ct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} ct`;
const hhmm = (iso: string) => iso.slice(11, 16);

/**
 * Goedkoopste venster boven de grafiek (backlog 32): kies 1, 2, 3, 4, 5 of 10 uur en zie meteen wanneer.
 * `upcoming` zijn de slots vanaf nu (uren of kwartieren), `res` het aantal slots per uur.
 */
export default function CheapestWindow({ upcoming, start, mean, win, setWin, transform, res = 1, explanation, showWait = true }: {
  upcoming: Hour[]; start: number | null; mean: number | null; win: number; setWin: (n: number) => void;
  transform: (p: number) => number; res?: 1 | 4; explanation?: string | null; showWait?: boolean;
}) {
  const { simple } = useSettings();
  const s = start != null ? upcoming[start] : null;
  const now = nowIso();
  let title = '';
  let wait = '';
  if (s) {
    const startMin = hourOf(s.time) * 60 + parseInt(s.time.slice(14, 16), 10);
    const endMin = (startMin + win * 60) % 1440;
    const end = `${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
    const isToday = dateKey(s.time) === now.slice(0, 10);
    const day = isToday ? 'Vandaag' : labelDay(s.time, true).replace(/^./, (c) => c.toUpperCase());
    title = `${day} van ${hhmm(s.time)} tot ${end}`;
    const waitH = start! / res;
    wait = start === 0 ? 'Nu beginnen: dit is het goedkoopste moment.'
      : waitH >= 24 ? `Over ${Math.round(waitH / 24)} ${Math.round(waitH / 24) === 1 ? 'dag' : 'dagen'}.`
      : `Over ${waitH % 1 === 0 ? waitH : waitH.toFixed(2).replace('.', ',')} uur.`;
  }
  return (
    <Card style={styles.card}>
      <Text style={[styles.q, simple && styles.qBig]}>Goedkoopste moment voor</Text>
      <Pills options={WINDOW_OPTIONS.map((w) => ({ v: w, l: `${w} uur` }))} value={win} onChange={setWin} big={simple} />
      {s && mean != null ? (
        <View>
          <Text style={[styles.title, simple && styles.titleBig]}>{title}</Text>
          <Text style={[styles.meta, simple && styles.metaBig]}>
            Gemiddeld <Text style={styles.price}>{ct(transform(mean))}</Text> per kWh{showWait ? ` · ${wait}` : '.'}
          </Text>
          {!!explanation && !simple && <Text style={styles.expl}>{explanation}</Text>}
        </View>
      ) : (
        <Text style={styles.meta}>Te weinig uren over voor een venster van {win} uur.</Text>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { borderColor: '#BFE0CD' },
  q: { fontSize: 15, fontWeight: '700', color: C.ink },
  qBig: { fontSize: 18 },
  title: { fontSize: 20, fontWeight: '800', color: C.accent, marginTop: 4, letterSpacing: -0.2 },
  titleBig: { fontSize: 26, lineHeight: 32 },
  meta: { fontSize: 15, color: C.ink, marginTop: 4, lineHeight: 21 },
  metaBig: { fontSize: 18, lineHeight: 25 },
  price: { fontWeight: '800' },
  expl: { fontSize: 14, color: C.muted, marginTop: 6, lineHeight: 20 },
});
