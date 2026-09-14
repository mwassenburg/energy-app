import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Forecast, Hour } from '../types';
import { Card, H1, H2, P, Small, Pills, Stat } from '../components/ui';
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

export default function DayScreen({ data, transform, unitLabel }: { data: Forecast; transform: (p: number) => number; unitLabel: string }) {
  const [offset, setOffset] = useState<0 | 1>(0);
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
  const current = hours[nowIndex ?? -1];
  const cwStart = cw ? upcoming[cw.start] : null;
  const waitH = cw && nowIndex != null && nowIndex >= 0 ? cw.start / r : null;

  return (
    <View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
        <H1>Nu</H1>
        <Pills options={[{ v: 0, l: 'Vandaag' }, { v: 1, l: 'Morgen' }]} value={offset} onChange={(v) => setOffset(v as 0 | 1)} />
      </View>
      {offset === 0 && <Verdict hours={data.hours} transform={transform} scope="today" />}
      {offset === 1 && <P muted>{isForecast ? 'De prijzen van morgen zijn rond 13:00 bekend. Tot die tijd zie je de verwachting.' : 'De definitieve prijzen voor morgen.'}</P>}

      {hours.length === 0 ? (
        <Card style={{ marginTop: 14 }}><P>Geen prijzen voor {labelDay(key + 'T12:00:00', true)}.</P></Card>
      ) : (
        <>
          <Card style={{ marginTop: 14 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
              {current && offset === 1 && <Stat value={fmt(transform(current.price))} label={`nu · ${hhmm(current.time)} (${unitLabel})`} />}
              {cw && cwStart && (
                <Stat value={`${hhmm(cwStart.time)} – ${endLabel(cwStart.time, win * r, r)}`} label={`goedkoopste ${win}u · ${fmt(transform(cw.mean), 3)} gem.`} tone="good" />
              )}
            </View>
            {waitH != null && (
              <Text style={styles.wait}>
                {waitH === 0 ? `Nu is het goedkoopst, nog ${win} uur lang.` : `⏳ Nog ${waitH % 1 === 0 ? waitH : waitH.toFixed(2).replace('.', ',')} uur wachten, daarna ${win} uur lang het goedkoopst.`}
              </Text>
            )}
          </Card>

          <Card>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
              <H2>{r === 4 ? 'Kwartierprijzen' : 'Uurprijzen'} {offset === 0 ? 'vandaag' : 'morgen'}</H2>
              {hasQuarters && <Pills options={[{ v: 1, l: 'Uur' }, { v: 4, l: 'Kwartier' }]} value={res} onChange={(v) => setRes(v as 1 | 4)} />}
            </View>
            <PriceChart hours={hours} transform={transform} nowIndex={nowIndex} mode={r === 4 ? 'quarter' : 'day'}
              highlight={cw ? { start: offsetIdx + cw.start, end: offsetIdx + cw.start + win * r } : null} />
            {r === 4 && <Small>Kwartierprijzen zijn de echte marktresolutie; de meeste leveranciers rekenen het uurgemiddelde af (Tibber en ANWB per kwartier).</Small>}
          </Card>

          <Card>
            <Pills label="Goedkoopste laadvenster van" options={[1, 2, 3, 5, 10].map((w) => ({ v: w, l: `${w}u` }))} value={win} onChange={setWin} />
            <Pills label="Duurste venster van" options={[1, 2, 3, 4, 5].map((w) => ({ v: w, l: `${w}u` }))} value={pwin} onChange={setPwin} />
            {pw && (
              <P>
                Duurste {pwin} uur: {hhmm(upcoming[pw.start].time)} tot {endLabel(upcoming[pw.start].time, pwin * r, r)}, gemiddeld{' '}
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
