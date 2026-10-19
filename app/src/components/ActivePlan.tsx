import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Card, H2, Small } from './ui';
import { useSettings } from '../settings';
import { activePlan, plansToConfirm, fmtDay, fmtTime, eur } from '../plans';
import { C } from '../theme';
import type { LedgerEntry } from '../store';

const windowsText = (e: LedgerEntry) => e.windows.map((w) => `${fmtDay(w.startMs)} ${fmtTime(w.startMs)} tot ${fmtTime(w.endMs)}`).join(', ');

/** The one plan that matters right now, plus the "did you charge?" question once a deadline has passed.
 *  Backlog 4: "Ja, geladen" shows the saving at once, in euro's and as a percentage, before it lands in the list. */
const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
/**
 * Backlog 55 (bij 34): tot 15 okt zette kiezen voor Vanzelf de routine meteen aan. Wie toen een routine kreeg zonder
 * hem zelf aan te zetten, kreeg plannen en vragen die hij nooit koos. Eén keer vragen of hij aan moet blijven;
 * stil uitzetten zou een routine die wel bewust aanstaat (Leo) kapotmaken.
 */
function RoutineCheck() {
  const { s, set, setLedger } = useSettings();
  const r = s.routine;
  if (!r.enabled || s.routineChecked) return null;
  const off = () => {
    set({ routine: { ...r, enabled: false }, routineChecked: true });
    // Openstaande routineplannen die nooit bewust gekozen zijn, gaan mee weg; zelf gemaakte plannen blijven.
    setLedger((l) => l.filter((e) => !(e.auto && e.status !== 'charged')));
  };
  return (
    <Card style={styles.ask} testID="routine-check">
      <H2>Je routine staat aan</H2>
      <Text style={styles.askT}>WattNu plant elke {DAYS.filter((_, i) => r.days[i]).join(', ')} een laadbeurt, klaar om {r.hour}:00. Wil je dat zo houden?</Text>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
        <Pressable style={[styles.btn, styles.btnYes]} onPress={() => set({ routineChecked: true })} testID="routine-keep"><Text style={styles.btnYesT}>Ja, laten staan</Text></Pressable>
        <Pressable style={styles.btn} onPress={off} testID="routine-off"><Text style={styles.btnT}>Uitzetten</Text></Pressable>
      </View>
    </Card>
  );
}

export default function ActivePlan({ onOpenPlanner, onEdit }: { onOpenPlanner?: (id?: string) => void; onEdit?: (e: LedgerEntry) => void }) {
  const { s, ledger, setLedger } = useSettings();
  const needsCheck = s.routine.enabled && !s.routineChecked;
  const active = activePlan(ledger);
  const toConfirm = plansToConfirm(ledger);
  const [reward, setReward] = useState<LedgerEntry | null>(null);
  const confirm = (e: LedgerEntry, charged: boolean) => {
    setLedger((l) => l.map((x) => (x.id === e.id ? { ...x, status: charged ? 'charged' : 'skipped', realisedSaving: charged ? x.plannedSaving : 0 } : x)));
    if (charged) setReward(e);
  };
  const total = ledger.reduce((sum, e) => sum + (e.realisedSaving ?? 0), 0);
  if (!active && toConfirm.length === 0 && !reward && !needsCheck) return null;
  return (
    <View>
      <RoutineCheck />
      {reward && (
        <Card style={styles.reward} testID="reward">
          <Text style={styles.rewardL}>Goed gepland</Text>
          <Text style={styles.rewardV}>{eur(reward.plannedSaving)}</Text>
          <Text style={styles.rewardS}>bespaard op deze laadbeurt</Text>
          {reward.naiveCost > 0 && <View style={styles.pct}><Text style={styles.pctT}>{Math.round((100 * reward.plannedSaving) / reward.naiveCost)}% goedkoper dan meteen laden</Text></View>}
          <Text style={styles.rewardS}>Je betaalde {eur(reward.plannedCost)} in plaats van {eur(reward.naiveCost)}.{total > reward.plannedSaving + 0.005 ? ` In totaal al ${eur(total)} bespaard met WattNu.` : ''}</Text>
          <Pressable style={[styles.btn, { marginTop: 14 }]} onPress={() => setReward(null)}><Text style={styles.btnT}>Oké</Text></Pressable>
        </Card>
      )}
      {toConfirm.map((e) => (
        <Card key={e.id} style={styles.ask}>
          <H2>Heb je geladen?</H2>
          <Text style={styles.askT}>Plan voor {fmtDay(e.deadlineMs)} {fmtTime(e.deadlineMs)}: laden {windowsText(e)}. Als dat gelukt is, bespaarde je {eur(e.plannedSaving)}.</Text>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
            <Pressable style={[styles.btn, styles.btnYes]} onPress={() => confirm(e, true)} testID="charged-yes"><Text style={styles.btnYesT}>Ja, geladen</Text></Pressable>
            <Pressable style={styles.btn} onPress={() => confirm(e, false)}><Text style={styles.btnT}>Nee</Text></Pressable>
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
              <Text style={styles.winP}>{w.kwh.toFixed(1).replace('.', ',')} kWh</Text>
            </View>
          ))}
          {active.auto && active.need && <Small>Accu nu aangenomen op {active.need.socNow}%. Klopt dat niet? Pas het aan onder Laadplan.</Small>}
          {onOpenPlanner && <Pressable onPress={() => onOpenPlanner(active.windows.length && active.windows[0].startMs > Date.now() ? active.id : undefined)} testID="week-edit"><Text style={styles.link}>Plan aanpassen ›</Text></Pressable>}
          {onEdit && active.windows.length > 0 && active.windows[0].startMs > Date.now() && <Pressable onPress={() => onEdit(active)} testID="active-edit"><Text style={styles.link}>Plan wijzigen ›</Text></Pressable>}
        </Card>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  ask: { backgroundColor: '#FDF3E3', borderColor: '#F1D9AE' },
  reward: { backgroundColor: '#F2FAF5', borderColor: '#CBE6D6', alignItems: 'center', paddingVertical: 22 },
  rewardL: { fontSize: 15, fontWeight: '700', color: C.ink },
  rewardV: { fontSize: 44, fontWeight: '800', color: C.accent, letterSpacing: -1, marginTop: 2 },
  rewardS: { fontSize: 15, color: C.muted, textAlign: 'center', marginTop: 4, lineHeight: 21 },
  pct: { backgroundColor: C.accentSoft, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 6, marginTop: 10 },
  pctT: { color: C.accent, fontWeight: '700', fontSize: 16 },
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
