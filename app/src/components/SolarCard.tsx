import React, { useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Forecast } from '../types';
import { Card, H2, P, Small, Pills } from './ui';
import { labelDay, todayKey, nowIso } from '../lib';
import { useSettings } from '../settings';
import { totalWp, type SolarHours } from '../solar';
import type { Profile } from '../planner';
import { calibActive } from '../ijkdag';

/** Waar de verwachting op gebaseerd is, in gewone woorden. */
function basis(p: Profile): string {
  const where = p.solarPlace ? `rond ${p.solarPlace}` : 'voor het midden van Nederland';
  if (calibActive(p.solarCalib, totalWp(p))) return `Verwachting op basis van het weer ${where}, geijkt op je opbrengst van ${p.solarCalib!.date.split('-').reverse().join('-')}.`;
  const how = p.solarMode === 'planes' ? 'met jouw dakvlakken (richting en helling)' : 'met een dakhelling van 35 graden';
  return `Verwachting op basis van het weer ${where}, ${how}.`;
}
import { C } from '../theme';

const kwh = (v: number) => `${v.toFixed(1).replace('.', ',')} kWh`;
const eur = (v: number) => `€ ${v.toFixed(2).replace('.', ',')}`;

/**
 * Backlog 17: wat leveren mijn zonnepanelen op. Vandaag/Morgen: totaal, waarde en het zonnigste blok.
 * Week: per dag. Alleen zichtbaar als je zonnepanelen hebt (29).
 */
export default function SolarCard({ data, transform, solar, scope }: { data: Forecast; transform: (p: number) => number; solar: SolarHours | null; scope: 'today' | 'tomorrow' | 'week' }) {
  const { s, simple } = useSettings();
  const [unit, setUnit] = useState<'kwh' | 'eur'>('kwh'); // backlog 56
  if (!s.profile.hasSolar) return null;
  if (totalWp(s.profile) <= 0) {
    return (
      <Card style={styles.card}>
        <H2>☀ Je zonnepanelen</H2>
        <P muted>Vul onder Meer › Mijn instellingen in hoeveel panelen je hebt en op welke kant ze liggen. Dan zie je hier wat ze opleveren.</P>
      </Card>
    );
  }
  if (!solar) return null;

  if (scope === 'week') {
    const days = data.days.map((d) => d.date).filter((k) => k >= todayKey(0)).slice(0, 7);
    // Backlog 56: per dag in kWh of in euro's. Euro's = elk uur de verwachte kWh maal jouw prijs van dat uur
    // (wat je niet hoeft te kopen als je de stroom zelf gebruikt; zelfde rekenregel als de kaart op Vandaag).
    const price = new Map(data.hours.map((h) => [h.time.slice(0, 13), transform(h.price)]));
    const per = days.map((k) => {
      const hs = Object.entries(solar).filter(([t]) => t.startsWith(k));
      return { k, v: hs.reduce((a, [, v]) => a + v, 0), e: hs.reduce((a, [t, v]) => a + v * Math.max(0, price.get(t.slice(0, 13)) ?? 0), 0) };
    });
    const show = (x: { v: number; e: number }) => (unit === 'eur' ? x.e : x.v);
    const max = Math.max(0.1, ...per.map(show));
    const total = per.reduce((a, x) => a + x.v, 0);
    const totalE = per.reduce((a, x) => a + x.e, 0);
    return (
      <Card style={styles.card}>
        <View style={styles.head}>
          <H2>☀ Je zonnepanelen deze week</H2>
          <Pills options={[{ v: 'kwh', l: 'kWh' }, { v: 'eur', l: '€' }]} value={unit} onChange={(v) => setUnit(v as 'kwh' | 'eur')} big={false} />
        </View>
        <Text style={[styles.big, simple && styles.bigSimple]} testID="solar-week-total">{unit === 'eur' ? `Naar verwachting ${eur(totalE)} waard` : `Naar verwachting ${kwh(total)}`}</Text>
        {per.map((x) => (
          <View key={x.k} style={styles.row}>
            <Text style={[styles.day, simple && styles.daySimple]}>{labelDay(x.k + 'T12:00:00')}</Text>
            <View style={styles.barWrap}><View style={[styles.bar, { width: `${(show(x) / max) * 100}%` }]} /></View>
            <Text style={[styles.val, simple && styles.valSimple]}>{unit === 'eur' ? eur(x.e) : kwh(x.v)}</Text>
          </View>
        ))}
        {unit === 'eur' && <Small>Waard als je de stroom zelf gebruikt: per uur de verwachte opbrengst maal jouw prijs van dat uur.{!simple ? ' Tot en met 2026 levert terugleveren via salderen ongeveer hetzelfde op; vanaf 2027 minder.' : ''}</Small>}
        {!simple && <Small>{basis(s.profile)}</Small>}
      </Card>
    );
  }

  const key = todayKey(scope === 'today' ? 0 : 1);
  const now = nowIso();
  const hours = data.hours.filter((h) => h.time.startsWith(key));
  const per = hours.map((h) => ({ h, k: solar[h.time.slice(0, 13)] ?? 0 }));
  const total = per.reduce((a, x) => a + x.k, 0);
  const rest = scope === 'today' ? per.filter((x) => x.h.time.slice(0, 13) >= now).reduce((a, x) => a + x.k, 0) : total;
  const value = per.reduce((a, x) => a + x.k * Math.max(0, transform(x.h.price)), 0);
  // Zonnigste blok van 3 uur: het moment om zelf stroom te gebruiken.
  let best = -1, bestSum = 0;
  for (let i = 0; i + 3 <= per.length; i++) { const sum = per[i].k + per[i + 1].k + per[i + 2].k; if (sum > bestSum) { bestSum = sum; best = i; } }
  const startH = best >= 0 ? parseInt(per[best].h.time.slice(11, 13), 10) : null;

  return (
    <Card style={styles.card}>
      <H2>☀ Je zonnepanelen {scope === 'today' ? 'vandaag' : 'morgen'}</H2>
      <Text style={[styles.big, simple && styles.bigSimple]}>Naar verwachting {kwh(total)}</Text>
      {total >= 0.1 && <P>Samen ongeveer {eur(value)} waard tegen jouw stroomprijs{scope === 'today' && rest < total - 0.05 ? `; nog ${kwh(rest)} vanaf nu` : ''}.</P>}
      {startH != null && bestSum >= 0.3 && (
        <P>Meeste zon tussen {startH} en {startH + 3} uur ({kwh(bestSum)}): een goed moment voor de vaatwasser, de was of de auto.</P>
      )}
      {total < 0.1 && <P muted>Weinig zon verwacht.</P>}
      {!simple && <Small>Tot en met 2026 levert terugleveren via salderen evenveel op als zelf gebruiken. Vanaf 2027 stopt salderen en is zelf gebruiken meer waard. {basis(s.profile)}</Small>}
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  card: { borderColor: '#F1DE9E', backgroundColor: '#FFFCF2' },
  big: { fontSize: 20, fontWeight: '800', color: C.sunInk, marginBottom: 6 },
  bigSimple: { fontSize: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  day: { width: 82, fontSize: 14, color: C.ink },
  daySimple: { fontSize: 16, width: 92 },
  barWrap: { flex: 1, height: 10, backgroundColor: '#F4EDD5', borderRadius: 5 },
  bar: { height: 10, backgroundColor: C.sun, borderRadius: 5 },
  val: { width: 72, textAlign: 'right', fontSize: 14, fontWeight: '700', color: C.ink },
  valSimple: { fontSize: 16, width: 82 },
});
