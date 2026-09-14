import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Forecast } from '../types';
import { Card, H1, H2, P, Small, Pills, Stat } from '../components/ui';
import PriceChart from '../components/PriceChart';
import { cheapestWindow, fmt, hourOf, labelDay, agoLabel, nowIso, dateKey } from '../lib';
import { C } from '../theme';

const WINDOWS = [1, 2, 3, 5, 10, 24];

export default function WeekScreen({ data, transform, unitLabel }: { data: Forecast; transform: (p: number) => number; unitLabel: string }) {
  const [win, setWin] = useState(3);
  const now = nowIso();
  const hours = useMemo(() => data.hours.filter((h) => h.time.slice(0, 13) >= now), [data, now]);
  const cw = useMemo(() => cheapestWindow(hours, win), [hours, win]);
  const nowIndex = hours.findIndex((h) => h.time.slice(0, 13) === now);
  const currentHour = data.hours.find((h) => h.time.slice(0, 13) === now);
  const shown = hours.map((h) => transform(h.price));
  const weekMean = shown.reduce((a, b) => a + b, 0) / Math.max(shown.length, 1);
  const sorted = hours.map((h, i) => ({ h, v: shown[i] })).sort((a, b) => a.v - b.v);
  const startH = cw ? hours[cw.start] : null;
  const explanation = startH ? data.days.find((d) => d.date === dateKey(startH.time))?.explanation : null;

  return (
    <View>
      <H1>Stroomprijzen komende week</H1>
      <P muted>Slim gebruikmaken van dynamische energieprijzen begint met langer dan een dag vooruitkijken. Deze voorspelling kijkt 7 dagen vooruit.</P>

      <Card style={{ marginTop: 14 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          <Stat value={currentHour ? `${fmt(transform(currentHour.price))}` : '–'} label={`stroomprijs nu (${unitLabel})`} />
          <Stat value={fmt(weekMean, 3)} label="gemiddeld komende week" />
        </View>
      </Card>

      <Card>
        <H2>Weekvoorspelling</H2>
        <PriceChart hours={hours} transform={transform} nowIndex={nowIndex} highlight={cw ? { start: cw.start, end: cw.start + win } : null} mode="week" />
        <Small>Bijgewerkt {agoLabel(data.meta.generated_at)}. Kale marktprijs (EPEX) tenzij All-in aan staat. Aan deze voorspelling kunnen geen rechten worden ontleend.</Small>
      </Card>

      <Card>
        <Pills label="Toon goedkoopste laadvenster van" options={WINDOWS.map((w) => ({ v: w, l: `${w}u` }))} value={win} onChange={setWin} />
        {cw && startH ? (
          <View>
            <Text style={styles.big}>
              Goedkoopste {win} uur: {labelDay(startH.time, true)} van {hourOf(startH.time)} tot {(hourOf(startH.time) + win) % 24} uur
            </Text>
            <P>Gemiddeld {fmt(transform(cw.mean), 3)} per kWh in dat venster.</P>
            {explanation && <P muted>Toelichting: {explanation}</P>}
          </View>
        ) : (
          <P muted>Nog geen data.</P>
        )}
      </Card>

      <View style={{ flexDirection: 'row', gap: 14, flexWrap: 'wrap' }}>
        <Card style={{ flex: 1, minWidth: 160 }}>
          <H2>5 goedkoopste uren</H2>
          {sorted.slice(0, 5).map(({ h, v }) => (
            <Row key={h.time} l={`${labelDay(h.time)} ${hourOf(h.time)}u`} v={fmt(v, 3)} tone="good" />
          ))}
        </Card>
        <Card style={{ flex: 1, minWidth: 160 }}>
          <H2>5 duurste uren</H2>
          {sorted.slice(-5).reverse().map(({ h, v }) => (
            <Row key={h.time} l={`${labelDay(h.time)} ${hourOf(h.time)}u`} v={fmt(v, 3)} tone="bad" />
          ))}
        </Card>
      </View>
    </View>
  );
}

function Row({ l, v, tone }: { l: string; v: string; tone: 'good' | 'bad' }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowL}>{l}</Text>
      <Text style={[styles.rowV, { color: tone === 'good' ? C.accent : C.warn }]}>{v}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  big: { fontSize: 17, fontWeight: '700', color: C.ink, marginBottom: 6, lineHeight: 24 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: C.line },
  rowL: { color: C.ink, fontSize: 14 },
  rowV: { fontWeight: '700', fontSize: 14 },
});
