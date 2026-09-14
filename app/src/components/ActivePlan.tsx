import React from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Card, H2, Small } from './ui';
import { useSettings } from '../settings';
import { activePlan, plansToConfirm, fmtDay, fmtTime, eur } from '../plans';
import { C } from '../theme';

/** The one plan that matters right now, plus the "did you charge?" question once a deadline has passed. */
export default function ActivePlan({ onOpenPlanner }: { onOpenPlanner?: () => void }) {
  const { ledger, setLedger } = useSettings();
  const active = activePlan(ledger);
  const toConfirm = plansToConfirm(ledger);
  const confirm = (id: string, charged: boolean) =>
    setLedger((l) => l.map((e) => (e.id === id ? { ...e, status: charged ? 'charged' : 'skipped', realisedSaving: charged ? e.plannedSaving : 0 } : e)));
  if (!active && toConfirm.length === 0) return null;
  return (
    <View>
      {toConfirm.map((e) => (
        <Card key={e.id} style={styles.ask}>
          <H2>Heb je geladen?</H2>
          <Text style={styles.askT}>Plan voor {fmtDay(e.deadlineMs)} {fmtTime(e.deadlineMs)}: {e.needKwh.toFixed(0)} kWh, {eur(e.plannedSaving)} bespaard als je in de vensters hebt geladen.</Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <Pressable style={[styles.btn, styles.btnYes]} onPress={() => confirm(e.id, true)}><Text style={styles.btnYesT}>Ja, geladen</Text></Pressable>
            <Pressable style={styles.btn} onPress={() => confirm(e.id, false)}><Text style={styles.btnT}>Nee</Text></Pressable>
          </View>
        </Card>
      ))}
      {active && (
        <Card style={styles.active}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <H2>{active.auto ? 'Jouw plan (automatisch)' : 'Jouw plan'}</H2>
            <Text style={styles.save}>{eur(active.plannedSaving)} bespaard</Text>
          </View>
          <Text style={styles.sub}>Klaar {fmtDay(active.deadlineMs)} {fmtTime(active.deadlineMs)} · {active.needKwh.toFixed(0)} kWh</Text>
          {active.windows.map((w, i) => (
            <View key={i} style={styles.win}>
              <View style={[styles.dot, w.forecast && styles.dotF]} />
              <Text style={styles.winT}><Text style={{ fontWeight: '700' }}>{fmtDay(w.startMs)} {fmtTime(w.startMs)}</Text> tot {fmtTime(w.endMs)}</Text>
              <Text style={styles.winP}>{w.kwh.toFixed(1)} kWh</Text>
            </View>
          ))}
          {active.auto && active.need && <Small>Accu nu aangenomen op {active.need.socNow}%. Klopt dat niet? Pas het aan onder Laadplan.</Small>}
          {onOpenPlanner && <Pressable onPress={onOpenPlanner}><Text style={styles.link}>Plan aanpassen ›</Text></Pressable>}
        </Card>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  ask: { backgroundColor: '#FDF3E3', borderColor: '#F1D9AE' },
  askT: { fontSize: 14, color: C.ink, lineHeight: 20 },
  btn: { borderWidth: 1, borderColor: C.line, borderRadius: 999, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: '#fff' },
  btnT: { color: C.ink, fontWeight: '700' },
  btnYes: { backgroundColor: C.accent, borderColor: C.accent },
  btnYesT: { color: '#fff', fontWeight: '700' },
  active: { backgroundColor: '#F2FAF5' },
  save: { color: C.accent, fontWeight: '800', fontSize: 16 },
  sub: { color: C.muted, fontSize: 13, marginBottom: 6 },
  win: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, borderTopWidth: 1, borderTopColor: C.line },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.accent },
  dotF: { backgroundColor: '#fff', borderWidth: 2.5, borderColor: C.forecast },
  winT: { flex: 1, fontSize: 14, color: C.ink },
  winP: { fontSize: 12, color: C.muted },
  link: { color: C.accent, fontWeight: '700', marginTop: 10 },
});
