import React from 'react';
import { View, Text, Pressable, StyleSheet, ViewStyle } from 'react-native';
import { C, R } from '../theme';

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[s.card, style]}>{children}</View>;
}
export function H1({ children }: { children: React.ReactNode }) {
  return <Text style={s.h1}>{children}</Text>;
}
export function H2({ children }: { children: React.ReactNode }) {
  return <Text style={s.h2}>{children}</Text>;
}
export function P({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  return <Text style={[s.p, muted && { color: C.muted }]}>{children}</Text>;
}
export function Small({ children }: { children: React.ReactNode }) {
  return <Text style={s.small}>{children}</Text>;
}

export function Pills<T extends string | number>({ options, value, onChange, label }: { options: { v: T; l: string }[]; value: T; onChange: (v: T) => void; label?: string }) {
  return (
    <View style={s.pillRow}>
      {label && <Text style={s.pillLabel}>{label}</Text>}
      {options.map((o) => (
        <Pressable key={String(o.v)} onPress={() => onChange(o.v)} style={[s.pill, o.v === value && s.pillOn]}>
          <Text style={[s.pillText, o.v === value && s.pillTextOn]}>{o.l}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Stat({ value, label, tone }: { value: string; label: string; tone?: 'good' | 'bad' }) {
  return (
    <View style={s.stat}>
      <Text style={[s.statV, tone === 'good' && { color: C.accent }, tone === 'bad' && { color: C.warn }]}>{value}</Text>
      <Text style={s.statL}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: C.card, borderRadius: R, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: C.line },
  h1: { fontSize: 26, fontWeight: '700', color: C.ink, marginBottom: 6, letterSpacing: -0.3 },
  h2: { fontSize: 17, fontWeight: '700', color: C.ink, marginBottom: 8 },
  p: { fontSize: 15, lineHeight: 22, color: C.ink },
  small: { fontSize: 12, color: C.muted, lineHeight: 17 },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginVertical: 8 },
  pillLabel: { color: C.muted, fontSize: 13, marginRight: 4 },
  pill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: C.line, backgroundColor: C.card },
  pillOn: { backgroundColor: C.ink, borderColor: C.ink },
  pillText: { color: C.ink, fontSize: 13, fontWeight: '600' },
  pillTextOn: { color: '#fff' },
  stat: { flex: 1, minWidth: 120, paddingVertical: 8 },
  statV: { fontSize: 24, fontWeight: '700', color: C.ink },
  statL: { fontSize: 12, color: C.muted, marginTop: 2 },
});
