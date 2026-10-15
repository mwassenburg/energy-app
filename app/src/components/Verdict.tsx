import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Hour, Day } from '../types';
import { hourOf, nowIso, labelDay, dateKey, cheapestWindow, partPrefix } from '../lib';
import { C } from '../theme';
import { useSettings } from '../settings';

const ct = (eurPerKwh: number) => `${(Math.abs(eurPerKwh) * 100).toFixed(1).replace('.', ',')} ct`;

/**
 * Openingskaart (backlog 2): is stroom nu goedkoop of duur ten opzichte van het gemiddelde,
 * en wanneer komt het goedkoopste moment. Vandaag vergelijkt met het daggemiddelde, Week met het weekgemiddelde.
 */
export default function Verdict({ hours, transform, scope, days }: { hours: Hour[]; transform: (p: number) => number; scope: 'today' | 'week'; days?: Day[] }) {
  const { simple } = useSettings();
  const now = nowIso();
  const todayKey = now.slice(0, 10);
  const cur = hours.find((h) => h.time.slice(0, 13) === now);
  // Vergelijkingsbasis: alle uren van vandaag, of alle uren van nu tot het eind van de voorspelling.
  const base = scope === 'today' ? hours.filter((h) => h.time.startsWith(todayKey)) : hours.filter((h) => h.time.slice(0, 13) >= now);
  if (!cur || base.length < 6) return null;
  const vals = base.map((h) => transform(h.price));
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const v = transform(cur.price);
  const diff = v - mean;
  // Stoplicht: goedkoopste derde groen, duurste derde rood, daartussen oranje.
  const sorted = [...vals].sort((a, b) => a - b);
  const p33 = sorted[Math.floor(sorted.length / 3)], p66 = sorted[Math.floor((sorted.length * 2) / 3)];
  const tone: 'good' | 'mid' | 'bad' = v <= p33 ? 'good' : v >= p66 ? 'bad' : 'mid';
  const avgWord = scope === 'today' ? 'daggemiddelde' : 'weekgemiddelde';
  const headline = Math.abs(diff) < 0.005 ? `Nu rond het ${avgWord}` : `Nu ${ct(diff)} ${diff < 0 ? 'onder' : 'boven'} het ${avgWord}`;

  const upcoming = hours.filter((h) => h.time.slice(0, 13) >= now && (scope === 'today' ? h.time.startsWith(todayKey) : true));
  const cw = cheapestWindow(upcoming, 3);
  const start = cw ? upcoming[cw.start] : null;
  let when = '';
  if (start && cw) {
    const range = `${hourOf(start.time)} tot ${(hourOf(start.time) + 3) % 24} uur`;
    const gem = `gem. ${ct(transform(cw.mean))} per kWh`;
    if (cw.start === 0) when = `Nu is het goedkoopste moment ${scope === 'week' ? 'van de week' : 'van vandaag'}, nog 3 uur lang (${gem}).`;
    else if (scope === 'today' || dateKey(start.time) === todayKey) when = `Goedkoopste moment vandaag: ${range}, ${gem}.`;
    else when = `Goedkoopste moment deze week: ${labelDay(start.time, true)} ${range}, ${gem}.`;
  }
  // Backlog 25: één zin waarom. Vandaag: de verklaring van vandaag; Week: waarom de goedkoopste dag goedkoop is.
  const BLAND = 'Een gemiddelde dag qua vraag en weer.';
  const whyDay = scope === 'today' ? todayKey : start ? dateKey(start.time) : null;
  const expl = whyDay ? days?.find((d) => d.date === whyDay)?.explanation : undefined;
  const whyDayLine = expl && expl !== BLAND
    ? (scope === 'today' || whyDay === todayKey ? `Vandaag: ${expl.charAt(0).toLowerCase()}${expl.slice(1)}` : `Waarom ${labelDay(whyDay + 'T12:00:00', true).split(' ')[0]} goedkoop is: ${expl.charAt(0).toLowerCase()}${expl.slice(1)}`)
    : null;
  // Backlog 25, vervolg: de zin van het dagdeel. Vandaag: het huidige dagdeel als dat afwijkt, anders het
  // eerstvolgende goedkopere dagdeel. Week: het dagdeel waarin het goedkoopste venster valt.
  const parts = whyDay ? days?.find((d) => d.date === whyDay)?.parts : undefined;
  let whyPart: string | null = null;
  if (parts && parts.length && whyDay) {
    const hourNow = parseInt(now.slice(11, 13), 10);
    const anchorHour = scope === 'today' ? hourNow : start ? hourOf(start.time) : hourNow;
    const cur = parts.find((p) => anchorHour >= p.start && anchorHour < p.end);
    let pick = cur && cur.verdict !== 'gemiddeld' ? cur : undefined;
    if (!pick && scope === 'today') pick = parts.find((p) => p.start > hourNow && p.verdict === 'lager');
    if (pick) whyPart = `${partPrefix(whyDay, pick.part, todayKey)} ${pick.tail}.`;
  }
  const why = whyPart ?? whyDayLine;
  const color = tone === 'good' ? C.accent : tone === 'bad' ? C.warn : C.mid;
  const label = tone === 'good' ? 'Goedkoop' : tone === 'bad' ? 'Duur' : 'Normaal';

  return (
    <View style={[styles.card, tone === 'good' && styles.good, tone === 'mid' && styles.midBg, tone === 'bad' && styles.bad]} accessibilityRole="summary">
      <View style={styles.badgeRow}>
        <View style={[styles.badge, { backgroundColor: color }]}><Text style={[styles.badgeT, simple && styles.badgeTBig]}>{label}</Text></View>
        <Text style={[styles.price, simple && styles.priceBig]}>{ct(v)} per kWh</Text>
      </View>
      <Text style={[styles.line1, simple && styles.line1Big]}>{headline}</Text>
      <Text style={[styles.sub, simple && styles.subBig]}>{scope === 'today' ? 'Daggemiddelde' : 'Weekgemiddelde'} {ct(mean)} per kWh{v < 0 ? '. Nu is de prijs negatief.' : '.'}</Text>
      {!!when && <Text style={[styles.line2, simple && styles.line2Big]}>{when}</Text>}
      {!!why && <Text style={[styles.why, simple && styles.whyBig]}>{why}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 14, padding: 16, marginTop: 14, marginBottom: 14, borderWidth: 1, borderColor: C.line },
  good: { backgroundColor: C.accentSoft, borderColor: '#BFE0CD' },
  midBg: { backgroundColor: C.midSoft, borderColor: '#EED9A8' },
  bad: { backgroundColor: C.warnSoft, borderColor: '#F1C4B8' },
  badgeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  badge: { borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4 },
  badgeT: { color: '#fff', fontWeight: '800', fontSize: 14 },
  badgeTBig: { fontSize: 17 },
  price: { fontSize: 16, fontWeight: '700', color: C.ink },
  priceBig: { fontSize: 20 },
  line1: { fontSize: 22, fontWeight: '800', color: C.ink, letterSpacing: -0.3, marginTop: 10 },
  line1Big: { fontSize: 28, lineHeight: 34 },
  sub: { fontSize: 14, color: C.muted, marginTop: 4 },
  subBig: { fontSize: 16 },
  line2: { fontSize: 16, color: C.ink, marginTop: 10, lineHeight: 22, fontWeight: '600' },
  line2Big: { fontSize: 19, lineHeight: 26 },
  why: { fontSize: 15, color: C.ink, marginTop: 8, lineHeight: 21 },
  whyBig: { fontSize: 17, lineHeight: 24 },
});
