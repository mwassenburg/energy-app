import React from 'react';
import { View, Text, Pressable, StyleSheet, ViewStyle } from 'react-native';
import { C, R } from '../theme';
import { useSettings } from '../settings';

// Leesbaarheid (backlog 31): basismaten zijn iets groter dan voorheen; in de weergave Eenvoudig (30) nog groter.
function useSimple(): boolean {
  try { return useSettings().simple; } catch { return false; }
}

export function Card({ children, style, testID }: { children: React.ReactNode; style?: ViewStyle; testID?: string }) {
  return <View style={[s.card, style]} testID={testID}>{children}</View>;
}
export function H1({ children }: { children: React.ReactNode }) {
  const simple = useSimple();
  return <Text style={[s.h1, simple && s.h1Big]}>{children}</Text>;
}
export function H2({ children }: { children: React.ReactNode }) {
  const simple = useSimple();
  return <Text style={[s.h2, simple && s.h2Big]}>{children}</Text>;
}
export function P({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  const simple = useSimple();
  return <Text style={[s.p, simple && s.pBig, muted && { color: C.muted }]}>{children}</Text>;
}
export function Small({ children }: { children: React.ReactNode }) {
  const simple = useSimple();
  return <Text style={[s.small, simple && s.smallBig]}>{children}</Text>;
}

export function Pills<T extends string | number>({ options, value, onChange, label, big }: { options: { v: T; l: string }[]; value: T; onChange: (v: T) => void; label?: string; big?: boolean }) {
  const simple = useSimple();
  const large = big ?? simple;
  return (
    <View style={s.pillRow} accessibilityRole="radiogroup">
      {label && <Text style={[s.pillLabel, large && s.pillLabelBig]}>{label}</Text>}
      {options.map((o) => (
        <Pressable key={String(o.v)} onPress={() => onChange(o.v)} style={[s.pill, large && s.pillBig, o.v === value && s.pillOn]}
          accessibilityRole="radio" accessibilityState={{ selected: o.v === value }}>
          <Text style={[s.pillText, large && s.pillTextBig, o.v === value && s.pillTextOn]}>{o.l}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Stat({ value, label, tone }: { value: string; label: string; tone?: 'good' | 'bad' }) {
  const simple = useSimple();
  return (
    <View style={s.stat}>
      <Text style={[s.statV, simple && s.statVBig, tone === 'good' && { color: C.accent }, tone === 'bad' && { color: C.warn }]}>{value}</Text>
      <Text style={[s.statL, simple && s.statLBig]}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: C.card, borderRadius: R, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: C.line },
  h1: { fontSize: 26, fontWeight: '700', color: C.ink, marginBottom: 6, letterSpacing: -0.3 },
  h1Big: { fontSize: 30 },
  h2: { fontSize: 18, fontWeight: '700', color: C.ink, marginBottom: 8 },
  h2Big: { fontSize: 21 },
  p: { fontSize: 16, lineHeight: 23, color: C.ink },
  pBig: { fontSize: 18, lineHeight: 26 },
  small: { fontSize: 13, color: C.muted, lineHeight: 18 },
  smallBig: { fontSize: 15, lineHeight: 21 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginVertical: 8 },
  pillLabel: { color: C.muted, fontSize: 14, marginRight: 4 },
  pillLabelBig: { fontSize: 16 },
  pill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, borderColor: C.line, backgroundColor: C.card },
  pillBig: { paddingHorizontal: 14, paddingVertical: 10 },
  pillOn: { backgroundColor: C.ink, borderColor: C.ink },
  pillText: { color: C.ink, fontSize: 14, fontWeight: '600' },
  pillTextBig: { fontSize: 16 },
  pillTextOn: { color: '#fff' },
  stat: { flex: 1, minWidth: 120, paddingVertical: 8 },
  statV: { fontSize: 26, fontWeight: '700', color: C.ink },
  statVBig: { fontSize: 30 },
  statL: { fontSize: 13, color: C.muted, marginTop: 2 },
  statLBig: { fontSize: 15 },
});
