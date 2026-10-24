import React, { useCallback, useEffect, useState } from 'react';
import { SafeAreaView, ScrollView, View, Text, Pressable, StyleSheet, ActivityIndicator, RefreshControl, Platform } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import type { Forecast } from './src/types';
import { loadForecast, stampLabel, hoursSince, SUPPLIERS } from './src/lib';
import { C } from './src/theme';
import { SettingsProvider, useSettings } from './src/settings';
import WeekScreen from './src/screens/WeekScreen';
import DayScreen from './src/screens/DayScreen';
import PlanScreen from './src/screens/PlanScreen';
import MoreScreen from './src/screens/MoreScreen';
import Onboarding from './src/screens/Onboarding';
import { ensureRoutinePlan } from './src/plans';
import { syncPush } from './src/push';
import InternScreen from './src/screens/InternScreen';
import { inject as injectAnalytics } from '@vercel/analytics';
import { installErrorReporting, setWhere } from './src/report';

// De interne pagina heeft twee ingangen: /intern en /?intern=1. Die tweede is er omdat de
// SPA-fallback in vercel.json /intern op de deploy niet opving (404 op productie, 16 okt 2026);
// "/" is een echt bestand en werkt dus altijd, los van de routering.
function internHere(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  try {
    return window.location.pathname.startsWith('/intern') || new URLSearchParams(window.location.search).get('intern') === '1';
  } catch {
    return false;
  }
}
const IS_INTERN = internHere();

// Meten hoe vaak testers de app openen (doel: 5 mensen, 2x per week). Alleen op het web; zonder cookies.
// Werkt pas nadat Web Analytics in het Vercel-project is aangezet.
if (Platform.OS === 'web' && typeof window !== 'undefined' && !IS_INTERN) {
  try { injectAnalytics(); } catch {}
}

// D29: een crash bij een tester of een afgeketste belofte melden we voortaan zelf (api/report.ts),
// in plaats van er via WhatsApp achter te komen. Zonder profiel of andere persoonsgegevens.
installErrorReporting();

type Tab = 'week' | 'today' | 'tomorrow' | 'plan' | 'more';
const ALL_TABS: { v: Tab; l: string; icon: string }[] = [
  { v: 'week', l: 'Week', icon: '📈' },
  { v: 'today', l: 'Vandaag', icon: '⚡' },
  { v: 'tomorrow', l: 'Morgen', icon: '🌅' },
  { v: 'plan', l: 'Laadplan', icon: '🔌' },
  { v: 'more', l: 'Meer', icon: '☰' },
];

export default function App() {
  return (
    <SettingsProvider>
      {IS_INTERN ? <InternShell /> : <Shell />}
    </SettingsProvider>
  );
}

function Shell() {
  const { s, set, transform, unitLabel, ledger, setLedger, simple } = useSettings();
  const [tab, setTab] = useState<Tab>(() => {
    // Deep link vanuit een pushmelding: /?tab=plan
    try { const t = new URLSearchParams(window.location.search).get('tab') as Tab | null; return t && ['week', 'today', 'tomorrow', 'plan', 'more'].includes(t) ? t : 'week'; } catch { return 'week'; }
  });
  // Backlog 50: na de onboarding altijd op Week beginnen. Wie de onboarding opnieuw doorliep vanuit Meer,
  // kwam anders terug op Meer (de oorzaak van "Eerst rondkijken landt in Meer" bij Joris).
  const wasOnboarded = React.useRef(s.onboarded);
  useEffect(() => { if (s.onboarded && !wasOnboarded.current) setTab('week'); wasOnboarded.current = s.onboarded; }, [s.onboarded]);
  // Backlog 49: "Plan aanpassen" op Week opent het laadplan met dat plan in het formulier.
  const [editId, setEditId] = useState<string | null>(null);
  const openPlanner = (id?: string) => { setEditId(id ?? null); setTab('plan'); };
  const [data, setData] = useState<Forecast | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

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
  // Niveau 3: keep the routine's next deadline planned, whichever tab is open.
  useEffect(() => {
    if (!data || !s.onboarded || !s.routine.enabled) return;
    ensureRoutinePlan(data, s.profile, s.routine, ledger)
      .then((r) => { if (r.entry && r.ledger !== ledger) setLedger(r.ledger); })
      .catch(() => {}); // planner offline: volgende keer opnieuw
  }, [data, s.routine, s.profile, s.onboarded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Meldingen aan: server op de hoogte houden van routine en profiel (bepaalt de inhoud van het dagelijkse bericht)
  useEffect(() => {
    if (!s.onboarded || !s.push) return;
    const t = setTimeout(() => { syncPush(s, ledger).catch(() => {}); }, 1500);
    return () => clearTimeout(t);
  }, [s.push, s.hasEV, s.routine, s.profile, s.onboarded, s.alerts, s.blockAlert, s.weekly, s.planAlert, ledger]); // eslint-disable-line react-hooks/exhaustive-deps

  const tabs = ALL_TABS.filter((t) => t.v !== 'plan' || s.hasEV);
  const activeTab: Tab = tabs.some((t) => t.v === tab) ? tab : 'week';
  useEffect(() => { setWhere(activeTab); }, [activeTab]);
  const supplierName = s.profile.supplier === 'generic' ? 'gemiddeld tarief' : SUPPLIERS[s.profile.supplier]?.name ?? s.profile.supplier;

  if (!s.onboarded) {
    return (
      <SafeAreaView style={styles.root}>
        <StatusBar style="dark" />
        <Onboarding data={data} />
      </SafeAreaView>
    );
  }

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
        <View style={styles.headRight}>
          {/* Backlog 30: weergave Eenvoudig of Uitgebreid, altijd binnen handbereik */}
          <Pressable onPress={() => set({ view: simple ? 'uitgebreid' : 'eenvoudig' })} style={styles.basis}
            accessibilityRole="switch" accessibilityState={{ checked: !simple }} accessibilityLabel="Weergave uitgebreid">
            <Text style={styles.basisT}>{simple ? 'Eenvoudig' : 'Uitgebreid'} ⇄</Text>
          </Pressable>
          {!simple && (
            <Pressable onPress={() => setTab('more')} style={[styles.basis, { flexShrink: 1 }]}>
              <Text style={styles.basisT} numberOfLines={1}>{s.priceBasis === 'allin' ? `Jouw prijs · ${supplierName}` : 'Beursprijs'}</Text>
            </Pressable>
          )}
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} />}>
        {!data && !err && <ActivityIndicator color={C.accent} style={{ marginTop: 60 }} />}
        {err && !data && (
          <View style={styles.errBox}>
            <Text style={styles.errT}>De prijzen laden even niet.</Text>
            <Text style={styles.errS}>Controleer je internetverbinding en trek het scherm omlaag om opnieuw te proberen.</Text>
          </View>
        )}
        {/* D18: er zit geen momentopname meer in de app-bundel. Is er nog nooit iets opgehaald en
            lukt het nu niet, dan is er niets te tonen; dat is beter dan oude prijzen laten staan. */}
        {data && activeTab === 'week' && <WeekScreen data={data} transform={transform} unitLabel={unitLabel} onOpenPlanner={s.hasEV ? openPlanner : undefined} />}
        {data && activeTab === 'today' && <DayScreen data={data} transform={transform} unitLabel={unitLabel} offset={0} />}
        {data && activeTab === 'tomorrow' && <DayScreen data={data} transform={transform} unitLabel={unitLabel} offset={1} />}
        {data && activeTab === 'plan' && <PlanScreen data={data} editId={editId} onEditTaken={() => setEditId(null)} />}
        {data && activeTab === 'more' && <MoreScreen data={data} transform={transform} />}
        <View style={{ height: 24 }} />
      </ScrollView>
      <View style={styles.tabbar}>
        {tabs.map((t) => (
          <Pressable key={t.v} onPress={() => setTab(t.v)} style={styles.tab}>
            <Text style={styles.tabIcon}>{t.icon}</Text>
            <Text style={[styles.tabText, activeTab === t.v && styles.tabOn]}>{t.l}</Text>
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
  headRight: { flexDirection: 'row', gap: 6, flexShrink: 1, justifyContent: 'flex-end', alignItems: 'center', marginLeft: 8 },
  basis: { backgroundColor: C.bg, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderColor: C.line },
  basisT: { fontSize: 12, fontWeight: '600', color: C.ink },
  content: { padding: 16, maxWidth: 820, width: '100%', alignSelf: 'center' },
  errBox: { marginTop: 40, alignItems: 'center', padding: 20 },
  errT: { fontSize: 18, fontWeight: '700', color: C.ink },
  errS: { color: C.muted, marginTop: 6, textAlign: 'center', lineHeight: 20 },
  tabbar: { flexDirection: 'row', backgroundColor: C.card, borderTopWidth: 1, borderTopColor: C.line, paddingBottom: Platform.OS === 'ios' ? 14 : 6, paddingTop: 6 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 4 },
  tabIcon: { fontSize: 18 },
  tabText: { fontSize: 12, color: C.muted, marginTop: 2 },
  tabOn: { color: C.accent, fontWeight: '700' },
});

/** Interne pagina (backlog D3), alleen voor Mattijs en Joris: /intern. */
function InternShell() {
  const [data, setData] = useState<Forecast | null>(null);
  useEffect(() => { loadForecast().then(setData).catch(() => {}); }, []);
  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.content}>
        {data ? <InternScreen data={data} /> : <ActivityIndicator color={C.accent} style={{ marginTop: 60 }} />}
      </ScrollView>
    </SafeAreaView>
  );
}
