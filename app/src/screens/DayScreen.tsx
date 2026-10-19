import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Forecast, Hour } from '../types';
import { Card, H1, H2, P, Small, Pills } from '../components/ui';
import PriceChart from '../components/PriceChart';
import { cheapestWindow, priciestWindow, fmt, hourOf, todayKey, nowIso, nowIsoMinute, labelDay } from '../lib';

const hhmm = (iso: string) => iso.slice(11, 16);
function endLabel(startIso: string, slots: number, res: 1 | 4): string {
  const mins = hourOf(startIso) * 60 + parseInt(startIso.slice(14, 16), 10) + (slots * 60) / res;
  const m = mins % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
import { C } from '../theme';
import Verdict from '../components/Verdict';
import CheapestWindow from '../components/CheapestWindow';
import { useSettings } from '../settings';
import { useSolar, alignSolar } from '../solar';
import SolarCard from '../components/SolarCard';
import { TwoLines } from '../components/ForecastInfo';
import { sunStyles } from '../components/SunToggle';
import { Pressable } from 'react-native';

export default function DayScreen({ data, transform, unitLabel, offset }: { data: Forecast; transform: (p: number) => number; unitLabel: string; offset: 0 | 1 }) {
  const { s, set, simple } = useSettings();
  const solar = useSolar(s.profile);
  const showSolar = s.showSolar !== false;
  const [win, setWin] = useState(3);
  const [pwin, setPwin] = useState(3);
  const [res, setRes] = useState<1 | 4>(1); // 1 = per uur, 4 = per kwartier
  const key = todayKey(offset);
  const now = nowIso();
  const quartersDay = useMemo(() => (data.quarters ?? []).filter((q) => q.time.startsWith(key)), [data, key]);
  const hasQuarters = quartersDay.length >= 90;
  const hourly = useMemo(() => data.hours.filter((h) => h.time.startsWith(key)), [data, key]);
  const hours: Hour[] = useMemo(
    () => (res === 4 && hasQuarters ? quartersDay.map((q) => ({ time: q.time, price: q.price, source: 'epex' as const, horizon: 0 })) : hourly),
    [res, hasQuarters, quartersDay, hourly],
  );
  const r: 1 | 4 = res === 4 && hasQuarters ? 4 : 1;
  const nowKey = r === 4 ? nowIsoMinute().slice(0, 14) + (Math.floor(parseInt(nowIsoMinute().slice(14, 16), 10) / 15) * 15).toString().padStart(2, '0') : now;
  const nowIndex = offset === 0 ? hours.findIndex((h) => (r === 4 ? h.time.slice(0, 16) === nowKey : h.time.slice(0, 13) === now)) : undefined;
  const upcoming = offset === 0 && nowIndex != null && nowIndex >= 0 ? hours.slice(nowIndex) : hours;
  const cw = cheapestWindow(upcoming, win * r);
  const pw = priciestWindow(upcoming, pwin * r);
  const offsetIdx = hours.length - upcoming.length;
  const isForecast = hours.some((h) => h.source === 'forecast');

  return (
    <View>
      <H1>{offset === 0 ? 'Vandaag' : 'Morgen'}</H1>
      {offset === 0 && <Verdict hours={data.hours} transform={transform} scope="today" days={data.days} />}
      {offset === 1 && <Verdict hours={data.hours} transform={transform} scope="tomorrow" days={data.days} />}

      {hours.length === 0 ? (
        <Card style={{ marginTop: 14 }}><P>Geen prijzen voor {labelDay(key + 'T12:00:00', true)}.</P></Card>
      ) : (
        <>
          {/* Backlog 32: goedkoopste venster boven de grafiek */}
          <View>
            <CheapestWindow upcoming={upcoming} start={cw?.start ?? null} mean={cw?.mean ?? null} win={win} setWin={setWin} transform={transform} res={r} showWait={offset === 0 && nowIndex != null && nowIndex >= 0} />
          </View>

          <Card>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
              <H2>{r === 4 ? 'Kwartierprijzen' : 'Uurprijzen'} {offset === 0 ? 'vandaag' : 'morgen'}</H2>
              {solar && r === 1 && (
                <Pressable onPress={() => set({ showSolar: !showSolar })} style={[sunStyles.pill, showSolar && sunStyles.pillOn]} accessibilityRole="switch" accessibilityState={{ checked: showSolar }}>
                  <Text style={[sunStyles.pillT, showSolar && sunStyles.pillTOn]}>☀ Zon {showSolar ? 'aan' : 'uit'}</Text>
                </Pressable>
              )}
              {hasQuarters && !simple && <Pills options={[{ v: 1, l: 'Uur' }, { v: 4, l: 'Kwartier' }]} value={res} onChange={(v) => setRes(v as 1 | 4)} />}
            </View>
            <PriceChart hours={hours} transform={transform} nowIndex={nowIndex} mode={r === 4 ? 'quarter' : 'day'} solar={showSolar && r === 1 ? alignSolar(solar, hours.map((h) => h.time)) : undefined}
              highlight={cw ? { start: offsetIdx + cw.start, end: offsetIdx + cw.start + win * r } : null} />
            {r === 1 && <TwoLines hours={hours} transform={transform} isToday={offset === 0} />}
            {r === 4 && <Small>Per kwartier stelt de beurs de prijs echt vast; de meeste leveranciers rekenen per uur af (Tibber en ANWB per kwartier).</Small>}
          </Card>

          <SolarCard data={data} transform={transform} solar={solar} scope={offset === 0 ? 'today' : 'tomorrow'} />

          {!simple && pw && (
            <Card>
              <Pills label="Duurste venster van" options={[1, 2, 3, 4, 5].map((w) => ({ v: w, l: `${w}u` }))} value={pwin} onChange={setPwin} />
              <P>
                Duurste {pwin} uur: {hhmm(upcoming[pw.start].time)} tot {endLabel(upcoming[pw.start].time, pwin * r, r)}, gemiddeld{' '}
                <Text style={{ color: C.warn, fontWeight: '700' }}>{fmt(transform(pw.mean), 3)}</Text> per kWh. Vermijd dan de vaatwasser, de auto en de boiler.
              </P>
            </Card>
          )}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ wait: { marginTop: 8, fontSize: 15, color: C.ink, fontWeight: '600' } });
