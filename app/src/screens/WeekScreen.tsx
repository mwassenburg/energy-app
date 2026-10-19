import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import type { Forecast } from '../types';
import { Card, H1, H2, P, Small, Pills } from '../components/ui';
import PriceChart from '../components/PriceChart';
import CheapestWindow from '../components/CheapestWindow';
import { cheapestWindow, fmt, hourOf, labelDay, agoLabel, nowIso, dateKey, todayKey } from '../lib';
import { C } from '../theme';
import Verdict from '../components/Verdict';
import ActivePlan from '../components/ActivePlan';
import DaysScreen from './DaysScreen';
import { useSettings } from '../settings';
import { useSolar, alignSolar } from '../solar';
import SolarCard from '../components/SolarCard';
import PriceBuildup from '../components/PriceBuildup';
import ForecastInfo, { TwoLines } from '../components/ForecastInfo';
import { sunStyles } from '../components/SunToggle';

/** Backlog 45: hoe zeker de voorspelling per dag is, in één regel onder de weekgrafiek. */
function ConfidenceLine({ days }: { days: Forecast['days'] }) {
  const withC = days.filter((d) => d.confidence);
  if (!withC.length) return null;
  const groups: { label: string; days: string[] }[] = [];
  for (const d of withC) {
    const name = labelDay(d.date + 'T12:00:00').split(' ')[0];
    const g = groups[groups.length - 1];
    if (g && g.label === d.confidence) g.days.push(name); else groups.push({ label: d.confidence!, days: [name] });
  }
  const span = (ds: string[]) => (ds.length <= 2 ? ds.join(' en ') : `${ds[0]} t/m ${ds[ds.length - 1]}`);
  const color = (l: string) => (l === 'zeker' ? C.accent : l === 'vrij zeker' ? C.ink : C.warn);
  return (
    <Text style={styles.conf}>
      {groups.map((g, i) => (
        <Text key={i}>{i > 0 ? ' · ' : ''}{span(g.days)} <Text style={{ color: color(g.label), fontWeight: '700' }}>{g.label}</Text></Text>
      ))}
    </Text>
  );
}

export default function WeekScreen({ data, transform, unitLabel, onOpenPlanner }: { data: Forecast; transform: (p: number) => number; unitLabel: string; onOpenPlanner?: (id?: string) => void }) {
  const { s, set, simple } = useSettings();
  const solar = useSolar(s.profile);
  const showSolar = s.showSolar !== false;
  const [win, setWin] = useState(3);
  const [showDays, setShowDays] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [showWeek, setShowWeek] = useState(false);
  const now = nowIso();
  // Backlog 16 en 27: één grafiek met de keuze Vandaag, Morgen of Week, en in de dagweergave bladeren
  // naar een andere dag. `scope` is 'week' of de datumsleutel van een dag.
  const [scope, setScope] = useState<string>('week');
  const dayKeys = useMemo(() => [...new Set(data.hours.map((h) => dateKey(h.time)))].filter((k) => k >= todayKey(0)), [data]);
  const weekHours = useMemo(() => data.hours.filter((h) => h.time.slice(0, 13) >= now), [data, now]);
  // Dagweergave: de hele dag zoals op het tabblad Vandaag, met het nu-streepje; het goedkoopste venster
  // telt alleen de uren die nog komen.
  const hours = useMemo(() => (scope === 'week' ? weekHours : data.hours.filter((h) => dateKey(h.time) === scope)), [scope, weekHours, data]);
  const nowIndex = hours.findIndex((h) => h.time.slice(0, 13) === now);
  const upcoming = useMemo(() => (nowIndex > 0 ? hours.slice(nowIndex) : hours), [hours, nowIndex]);
  const cwUp = useMemo(() => cheapestWindow(upcoming, win), [upcoming, win]);
  const cw = cwUp ? { ...cwUp, start: cwUp.start + Math.max(nowIndex, 0) } : null;
  const shown = weekHours.map((h) => transform(h.price));
  const weekMean = shown.reduce((a, b) => a + b, 0) / Math.max(shown.length, 1);
  const sorted = weekHours.map((h, i) => ({ h, v: shown[i] })).sort((a, b) => a.v - b.v);
  const scopeIdx = dayKeys.indexOf(scope);
  const scopeTitle = scope === 'week' ? '7 dagen vooruit' : scope === todayKey(0) ? 'Vandaag' : scope === todayKey(1) ? 'Morgen' : labelDay(scope + 'T12:00:00', true).replace(/^./, (c) => c.toUpperCase());
  const scopeDay = scope === 'week' ? null : data.days.find((d) => d.date === scope);

  return (
    <View>
      <H1>Deze week</H1>
      <Verdict hours={data.hours} transform={transform} scope="week" days={data.days} />
      {!!data.week_summary?.lines?.length && (
        <Card style={styles.weekCard}>
          <Pressable onPress={() => setShowWeek(!showWeek)} accessibilityRole="button">
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><H2>Zo ziet de stroomweek eruit</H2><Text style={{ color: C.muted }}>{showWeek ? '▾' : '▸'}</Text></View>
          </Pressable>
          {(showWeek ? data.week_summary.lines : data.week_summary.lines.slice(0, 2)).map((l, i) => (
            <Text key={i} style={[styles.weekLine, simple && styles.weekLineBig]}>{l}</Text>
          ))}
          {!showWeek && data.week_summary.lines.length > 2 && <Small>Tik voor de hele week.</Small>}
        </Card>
      )}
      <ActivePlan onOpenPlanner={onOpenPlanner} />

      <CheapestWindow upcoming={hours} start={cw?.start ?? null} mean={cw?.mean ?? null} win={win} setWin={setWin} transform={transform} />

      <Card>
        {/* Backlog 16: vandaag, morgen of de week in dezelfde grafiek. Backlog 27: in de dagweergave bladeren. */}
        <Pills options={[{ v: todayKey(0), l: 'Vandaag' }, { v: todayKey(1), l: 'Morgen' }, { v: 'week', l: 'Week' }]} value={dayKeys.includes(scope) && scope !== todayKey(0) && scope !== todayKey(1) ? '' : scope} onChange={(v) => setScope(String(v))} big={simple} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            {scope !== 'week' && (
              <Pressable onPress={() => scopeIdx > 0 && setScope(dayKeys[scopeIdx - 1])} disabled={scopeIdx <= 0} accessibilityLabel="Vorige dag" style={[styles.nav, scopeIdx <= 0 && styles.navOff]}><Text style={styles.navT}>‹</Text></Pressable>
            )}
            <H2>{scopeTitle}</H2>
            {scope !== 'week' && (
              <Pressable onPress={() => scopeIdx >= 0 && scopeIdx < dayKeys.length - 1 && setScope(dayKeys[scopeIdx + 1])} disabled={scopeIdx < 0 || scopeIdx >= dayKeys.length - 1} accessibilityLabel="Volgende dag" style={[styles.nav, (scopeIdx < 0 || scopeIdx >= dayKeys.length - 1) && styles.navOff]}><Text style={styles.navT}>›</Text></Pressable>
            )}
          </View>
          {solar && (
            <Pressable onPress={() => set({ showSolar: !showSolar })} style={[sunStyles.pill, showSolar && sunStyles.pillOn]} accessibilityRole="switch" accessibilityState={{ checked: showSolar }}>
              <Text style={[sunStyles.pillT, showSolar && sunStyles.pillTOn]}>☀ Zon {showSolar ? 'aan' : 'uit'}</Text>
            </Pressable>
          )}
        </View>
        <View>
          <Small>{scope === 'week' ? `gem. ${fmt(weekMean, 3)}` : scopeDay ? `gem. ${fmt(transform(scopeDay.mean), 3)}` : ''} · {unitLabel}{scopeDay?.confidence && scopeDay.confidence !== 'zeker' ? ` · voorspelling ${scopeDay.confidence}` : ''}</Small>
        </View>
        {hours.length ? (
          <PriceChart hours={hours} transform={transform} nowIndex={nowIndex >= 0 ? nowIndex : undefined} highlight={cw ? { start: cw.start, end: cw.start + win } : null} mode={scope === 'week' ? 'week' : 'day'} solar={showSolar ? alignSolar(solar, hours.map((h) => h.time)) : undefined} />
        ) : (
          <P muted>Geen prijzen voor deze dag.</P>
        )}
        {scope !== 'week' && <TwoLines hours={hours} transform={transform} isToday={scope === todayKey(0)} />}
        <Small>Bijgewerkt {agoLabel(data.meta.generated_at)}.</Small>
        {scope === 'week' ? <ConfidenceLine days={data.days} /> : (scopeDay?.parts?.length ? <Text style={styles.dayWhy}>{scopeDay.parts.filter((p) => p.verdict !== 'gemiddeld').map((p) => p.text).join(' ')}</Text> : null)}
      </Card>

      <ForecastInfo data={data} transform={transform} />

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
        {showInfo && <P muted>Met een dynamisch contract betaal je elk uur een andere prijs. De prijzen voor morgen zijn rond 13:00 bekend; de dagen daarna voorspelt WattNu op basis van wind, zon, temperatuur en het weekpatroon. Donkergroen is zeker, lichtgroen is verwacht.{simple ? '' : ' Onder Meer zie je hoe goed die verwachting uitkomt.'}</P>}
        {showInfo && <View style={{ marginTop: 12 }}><PriceBuildup data={data} card={false} /></View>}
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
  weekCard: { borderColor: '#BFE0CD' },
  weekLine: { fontSize: 15, color: C.ink, lineHeight: 21, marginTop: 4 },
  weekLineBig: { fontSize: 17, lineHeight: 24 },
  conf: { fontSize: 12.5, color: C.muted, marginTop: 4 },
  dayWhy: { fontSize: 13, color: C.ink, marginTop: 6, lineHeight: 18 },
  nav: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, borderColor: C.line, alignItems: 'center', justifyContent: 'center', backgroundColor: C.card },
  navOff: { opacity: 0.35 },
  navT: { fontSize: 20, lineHeight: 22, color: C.ink, fontWeight: '700' },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.line },
  rowL: { color: C.ink, fontSize: 15 },
  rowV: { fontWeight: '700', fontSize: 15 },
});
