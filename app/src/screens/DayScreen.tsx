import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Forecast } from '../types';
import { Card, H1, H2, P, Small, Pills, Stat } from '../components/ui';
import PriceChart from '../components/PriceChart';
import { cheapestWindow, priciestWindow, fmt, hourOf, todayKey, nowIso, labelDay } from '../lib';
import { C } from '../theme';

export default function DayScreen({ data, transform, unitLabel, offset }: { data: Forecast; transform: (p: number) => number; unitLabel: string; offset: 0 | 1 }) {
  const [win, setWin] = useState(3);
  const [pwin, setPwin] = useState(3);
  const key = todayKey(offset);
  const now = nowIso();
  const hours = useMemo(() => data.hours.filter((h) => h.time.startsWith(key)), [data, key]);
  const nowIndex = offset === 0 ? hours.findIndex((h) => h.time.slice(0, 13) === now) : undefined;
  const upcoming = offset === 0 && nowIndex != null && nowIndex >= 0 ? hours.slice(nowIndex) : hours;
  const cw = cheapestWindow(upcoming, win);
  const pw = priciestWindow(upcoming, pwin);
  const offsetIdx = hours.length - upcoming.length;
  const isForecast = hours.some((h) => h.source === 'forecast');
  const current = hours[nowIndex ?? -1];
  const cwStart = cw ? upcoming[cw.start] : null;
  const waitH = cw && nowIndex != null && nowIndex >= 0 ? cw.start : null;

  return (
    <View>
      <H1>{offset === 0 ? 'Stroomprijs vandaag' : 'Stroomprijs morgen'}</H1>
      <P muted>
        {offset === 0
          ? 'De actuele stroomprijs van dit moment in Nederland, plus het goedkoopste laadvenster van vandaag.'
          : isForecast
            ? 'De EPEX-prijzen van morgen worden rond 13:00 gepubliceerd. Tot die tijd zie je onze voorspelling.'
            : 'De definitieve EPEX-uurprijzen voor morgen, gepubliceerd rond 13:00.'}
      </P>

      {hours.length === 0 ? (
        <Card style={{ marginTop: 14 }}><P>Geen prijzen voor {labelDay(key + 'T12:00:00', true)}.</P></Card>
      ) : (
        <>
          <Card style={{ marginTop: 14 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {current && <Stat value={fmt(transform(current.price))} label={`nu · ${hourOf(current.time)}:00 (${unitLabel})`} />}
              {cw && cwStart && (
                <Stat value={`${hourOf(cwStart.time)}:00 – ${(hourOf(cwStart.time) + win) % 24}:00`} label={`goedkoopste ${win}u · ${fmt(transform(cw.mean), 3)} gem.`} tone="good" />
              )}
            </View>
            {waitH != null && (
              <Text style={styles.wait}>
                {waitH === 0 ? `Nu is het goedkoopst, nog ${win} uur lang.` : `⏳ Nog ${waitH} uur wachten, daarna ${win} uur lang het goedkoopst.`}
              </Text>
            )}
          </Card>

          <Card>
            <H2>Uurprijzen {offset === 0 ? 'vandaag' : 'morgen'}</H2>
            <PriceChart hours={hours} transform={transform} nowIndex={nowIndex} mode="day"
              highlight={cw ? { start: offsetIdx + cw.start, end: offsetIdx + cw.start + win } : null} />
            <Small>Kale marktprijs (EPEX) tenzij All-in aan staat. Aan deze prijzen kunnen geen rechten worden ontleend.</Small>
          </Card>

          <Card>
            <Pills label="Goedkoopste laadvenster van" options={[1, 2, 3, 5, 10].map((w) => ({ v: w, l: `${w}u` }))} value={win} onChange={setWin} />
            <Pills label="Duurste venster van" options={[1, 2, 3, 4, 5].map((w) => ({ v: w, l: `${w}u` }))} value={pwin} onChange={setPwin} />
            {pw && (
              <P>
                Duurste {pwin} uur: {hourOf(upcoming[pw.start].time)}:00 tot {(hourOf(upcoming[pw.start].time) + pwin) % 24}:00, gemiddeld{' '}
                <Text style={{ color: C.warn, fontWeight: '700' }}>{fmt(transform(pw.mean), 3)}</Text> per kWh. Vermijd dan de vaatwasser, de auto en de boiler.
              </P>
            )}
          </Card>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ wait: { marginTop: 8, fontSize: 15, color: C.ink, fontWeight: '600' } });
