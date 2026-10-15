import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import type { Forecast } from '../types';
import { Card, H1, H2, P, Small } from '../components/ui';
import PriceChart from '../components/PriceChart';
import CheapestWindow from '../components/CheapestWindow';
import { cheapestWindow, fmt, hourOf, labelDay, agoLabel, nowIso, dateKey } from '../lib';
import { C } from '../theme';
import Verdict from '../components/Verdict';
import ActivePlan from '../components/ActivePlan';
import DaysScreen from './DaysScreen';
import { useSettings } from '../settings';
import { useSolar, alignSolar } from '../solar';
import SolarCard from '../components/SolarCard';
import { sunStyles } from '../components/SunToggle';

export default function WeekScreen({ data, transform, unitLabel, onOpenPlanner }: { data: Forecast; transform: (p: number) => number; unitLabel: string; onOpenPlanner?: () => void }) {
  const { s, set, simple } = useSettings();
  const solar = useSolar(s.profile);
  const showSolar = s.showSolar !== false;
  const [win, setWin] = useState(3);
  const [showDays, setShowDays] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const now = nowIso();
  const hours = useMemo(() => data.hours.filter((h) => h.time.slice(0, 13) >= now), [data, now]);
  const cw = useMemo(() => cheapestWindow(hours, win), [hours, win]);
  const nowIndex = hours.findIndex((h) => h.time.slice(0, 13) === now);
  const shown = hours.map((h) => transform(h.price));
  const weekMean = shown.reduce((a, b) => a + b, 0) / Math.max(shown.length, 1);
  const sorted = hours.map((h, i) => ({ h, v: shown[i] })).sort((a, b) => a.v - b.v);
  const startH = cw ? hours[cw.start] : null;
  const explanation = startH ? data.days.find((d) => d.date === dateKey(startH.time))?.explanation : null;

  return (
    <View>
      <H1>Deze week</H1>
      <Verdict hours={data.hours} transform={transform} scope="week" />
      <ActivePlan onOpenPlanner={onOpenPlanner} />

      <CheapestWindow upcoming={hours} start={cw?.start ?? null} mean={cw?.mean ?? null} win={win} setWin={setWin} transform={transform} explanation={explanation} />

      <Card>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <H2>7 dagen vooruit</H2>
          {solar && (
            <Pressable onPress={() => set({ showSolar: !showSolar })} style={[sunStyles.pill, showSolar && sunStyles.pillOn]} accessibilityRole="switch" accessibilityState={{ checked: showSolar }}>
              <Text style={[sunStyles.pillT, showSolar && sunStyles.pillTOn]}>☀ Zon {showSolar ? 'aan' : 'uit'}</Text>
            </Pressable>
          )}
        </View>
        <View>
          <Small>gem. {fmt(weekMean, 3)} · {unitLabel}</Small>
        </View>
        <PriceChart hours={hours} transform={transform} nowIndex={nowIndex} highlight={cw ? { start: cw.start, end: cw.start + win } : null} mode="week" solar={showSolar ? alignSolar(solar, hours.map((h) => h.time)) : undefined} />
        <Small>Bijgewerkt {agoLabel(data.meta.generated_at)}.</Small>
      </Card>

      <SolarCard data={data} transform={transform} solar={solar} scope="week" />

      <Card>
        <Pressable onPress={() => setShowDays(!showDays)} accessibilityRole="button">
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><H2>Per dag</H2><Text style={{ color: C.muted }}>{showDays ? '▾' : '▸'}</Text></View>
          <P muted>Gemiddelde, laagste en hoogste prijs per dag, met het goedkoopste 3-uursvenster.</P>
        </Pressable>
        {showDays && <DaysScreen data={data} transform={transform} embedded />}
      </Card>

      {/* Backlog 30: de 5 goedkoopste en duurste uren alleen in de weergave Uitgebreid */}
      {!simple && (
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
      )}

      <Card>
        <Pressable onPress={() => setShowInfo(!showInfo)} style={{ flexDirection: 'row', justifyContent: 'space-between' }} accessibilityRole="button"><H2>Hoe werkt dit?</H2><Text style={{ color: C.muted }}>{showInfo ? '▾' : '▸'}</Text></Pressable>
        {showInfo && <P muted>Met een dynamisch contract betaal je elk uur een andere prijs. De prijzen voor morgen zijn rond 13:00 bekend; de dagen daarna voorspelt WattNu op basis van wind, zon, temperatuur en het weekpatroon. Donkergroen is zeker, lichtgroen is verwacht. Onder Meer zie je hoe goed die verwachting uitkomt.</P>}
      </Card>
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
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.line },
  rowL: { color: C.ink, fontSize: 15 },
  rowV: { fontWeight: '700', fontSize: 15 },
});
