import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, Pressable, StyleSheet, ActivityIndicator, RefreshControl, Platform } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import type { Forecast } from './src/types';
import { loadForecast, allIn, SUPPLIERS, stampLabel, hoursSince } from './src/lib';
import { C } from './src/theme';
import { Pills } from './src/components/ui';
import WeekScreen from './src/screens/WeekScreen';
import DayScreen from './src/screens/DayScreen';
import DaysScreen from './src/screens/DaysScreen';
import MoreScreen from './src/screens/MoreScreen';
import PlanScreen from './src/screens/PlanScreen';

type Tab = 'week' | 'today' | 'tomorrow' | 'days' | 'plan' | 'more';
const TABS: { v: Tab; l: string; icon: string }[] = [
  { v: 'week', l: 'Week', icon: '📈' },
  { v: 'today', l: 'Vandaag', icon: '⚡' },
  { v: 'tomorrow', l: 'Morgen', icon: '🌅' },
  { v: 'days', l: 'Per dag', icon: '📅' },
  { v: 'plan', l: 'Laadplan', icon: '🔌' },
  { v: 'more', l: 'Meer', icon: 'ℹ️' },
];

export default function App() {
  const [tab, setTab] = useState<Tab>('week');
  const [data, setData] = useState<Forecast | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [basis, setBasis] = useState<'epex' | 'allin'>('epex');
  const [supplier, setSupplier] = useState('generic');

  const load = useCallback(async () => {
    try {
      setData(await loadForecast());
      setErr(null);
    } catch (e: any) {
      setErr(String(e?.message ?? e));
    } finally {
      setRefreshing(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const transform = useMemo(() => (basis === 'allin' ? (p: number) => allIn(p, supplier) : (p: number) => p), [basis, supplier]);
  const unitLabel = basis === 'allin' ? 'all-in' : 'kaal';

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="dark" />
      <View style={styles.header}>
        <View>
          <Text style={styles.brand}>⚡ WattNu</Text>
          {data && (
            <Text style={[styles.stamp, hoursSince(data.meta.generated_at) > 26 && styles.stampStale]}>
              {hoursSince(data.meta.generated_at) > 26 ? '⚠ Verouderd · ' : 'Bijgewerkt '}{stampLabel(data.meta.generated_at)}
            </Text>
          )}
        </View>
        <View style={styles.switch}>
          {(['epex', 'allin'] as const).map((b) => (
            <Pressable key={b} onPress={() => setBasis(b)} style={[styles.swBtn, basis === b && styles.swOn]}>
              <Text style={[styles.swText, basis === b && styles.swTextOn]}>{b === 'epex' ? 'Beurs' : 'All-in'}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      {basis === 'allin' && (
        <View style={styles.supplierRow}>
          <Pills label="Leverancier" options={Object.entries(SUPPLIERS).map(([k, v]) => ({ v: k, l: v.name }))} value={supplier} onChange={setSupplier} />
        </View>
      )}
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}>
        {!data && !err && <ActivityIndicator color={C.accent} style={{ marginTop: 60 }} />}
        {err && <Text style={styles.err}>Kon de voorspelling niet laden: {err}</Text>}
        {data && tab === 'week' && <WeekScreen data={data} transform={transform} unitLabel={unitLabel} />}
        {data && tab === 'today' && <DayScreen data={data} transform={transform} unitLabel={unitLabel} offset={0} />}
        {data && tab === 'tomorrow' && <DayScreen data={data} transform={transform} unitLabel={unitLabel} offset={1} />}
        {data && tab === 'days' && <DaysScreen data={data} transform={transform} />}
        {data && tab === 'plan' && <PlanScreen data={data} />}
        {data && tab === 'more' && <MoreScreen data={data} transform={transform} />}
        <View style={{ height: 24 }} />
      </ScrollView>
      <View style={styles.tabbar}>
        {TABS.map((t) => (
          <Pressable key={t.v} onPress={() => setTab(t.v)} style={styles.tab}>
            <Text style={styles.tabIcon}>{t.icon}</Text>
            <Text style={[styles.tabText, tab === t.v && styles.tabOn]}>{t.l}</Text>
          </Pressable>
        ))}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingTop: Platform.OS === 'android' ? 28 : 0 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10, backgroundColor: C.card, borderBottomWidth: 1, borderBottomColor: C.line },
  brand: { fontSize: 20, fontWeight: '800', color: C.accent, letterSpacing: -0.3 },
  stamp: { fontSize: 11, color: C.muted, marginTop: 1 },
  stampStale: { color: C.warn, fontWeight: '700' },
  switch: { flexDirection: 'row', backgroundColor: C.bg, borderRadius: 999, padding: 3 },
  swBtn: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 999 },
  swOn: { backgroundColor: C.ink },
  swText: { fontSize: 13, fontWeight: '600', color: C.ink },
  swTextOn: { color: '#fff' },
  supplierRow: { paddingHorizontal: 16, backgroundColor: C.card, borderBottomWidth: 1, borderBottomColor: C.line },
  content: { padding: 16, maxWidth: 820, width: '100%', alignSelf: 'center' },
  err: { color: C.warn, padding: 16 },
  tabbar: { flexDirection: 'row', backgroundColor: C.card, borderTopWidth: 1, borderTopColor: C.line, paddingBottom: Platform.OS === 'ios' ? 14 : 6, paddingTop: 6 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 4, paddingHorizontal: 2 },
  tabIcon: { fontSize: 18 },
  tabText: { fontSize: 10, color: C.muted, marginTop: 2 },
  tabOn: { color: C.accent, fontWeight: '700' },
});
