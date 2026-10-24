import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import type { Forecast } from '../types';
import { Card, H2, Small } from './ui';
import { ENERGY_TAX, VAT, SUPPLIERS, todayKey } from '../lib';
import { useSettings } from '../settings';
import { C } from '../theme';

const ct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} ct`;

/**
 * Backlog 26: waaruit jouw prijs bestaat, in één plaatje. Gestapeld van links naar rechts:
 * beursprijs + inkoopvergoeding + energiebelasting + btw = jouw prijs, met de gemiddelde beursprijs van vandaag
 * en de opslag van jouw leverancier. Btw komt over de som van de andere drie.
 */
/** De opbouw van jouw prijs in getallen; ook gebruikt voor de samenvatting van het uitklapblok (backlog 61). */
export function buildup(data: Forecast, supplier: string): { beurs: number; markup: number; btw: number; total: number } | null {
  const key = todayKey(0);
  const today = data.hours.filter((h) => h.time.startsWith(key));
  if (!today.length) return null;
  const beurs = today.reduce((a, h) => a + h.price, 0) / today.length;
  const markup = (SUPPLIERS[supplier] ?? SUPPLIERS.generic).markup;
  const exVat = beurs + markup + ENERGY_TAX;
  return { beurs, markup, btw: exVat * (VAT - 1), total: exVat * VAT };
}

export default function PriceBuildup({ data, card = true, heading = true }: { data: Forecast; card?: boolean; heading?: boolean }) {
  const { s, simple } = useSettings();
  const b = buildup(data, s.profile.supplier);
  if (!b) return null;
  const { beurs, markup, btw, total } = b;
  const sup = SUPPLIERS[s.profile.supplier] ?? SUPPLIERS.generic;
  const parts = [
    { k: 'Beursprijs', v: beurs, color: C.accent, uitleg: 'gemiddeld vandaag, verschilt per uur' },
    { k: 'Inkoopvergoeding', v: markup, color: '#7FB89B', uitleg: s.profile.supplier === 'generic' ? 'opslag van een gemiddelde leverancier' : `opslag van ${sup.name}` },
    { k: 'Energiebelasting', v: ENERGY_TAX, color: C.mid, uitleg: 'vast bedrag per kWh, in 2026' },
    { k: 'Btw', v: btw, color: '#B8B2A3', uitleg: '21% over de drie hierboven' },
  ];
  // Een negatieve beursprijs kan geen balkje krijgen; dan tellen we hem als nul in het plaatje en zeggen het erbij.
  const width = parts.reduce((a, p) => a + Math.max(0, p.v), 0);
  const body = (
    <View testID="price-buildup">
      {heading && <H2>Waaruit bestaat jouw prijs?</H2>}
      <View style={styles.bar} accessibilityLabel={`Beursprijs ${ct(beurs)}, inkoopvergoeding ${ct(markup)}, energiebelasting ${ct(ENERGY_TAX)}, btw ${ct(btw)}, samen ${ct(total)}`}>
        {parts.map((p) => (
          <View key={p.k} style={[styles.seg, { flex: Math.max(0, p.v) / width || 0.001, backgroundColor: p.color }]} />
        ))}
      </View>
      {parts.map((p, i) => (
        <View key={p.k} style={styles.row}>
          <View style={[styles.sw, { backgroundColor: p.color }]} />
          <View style={{ flex: 1 }}>
            <Text style={[styles.k, simple && styles.kBig]}>{i > 0 ? '+ ' : ''}{p.k}</Text>
            {!simple && <Text style={styles.u}>{p.uitleg}</Text>}
          </View>
          <Text style={[styles.v, simple && styles.kBig]}>{ct(p.v)}</Text>
        </View>
      ))}
      <View style={[styles.row, styles.totalRow]}>
        <View style={[styles.sw, { backgroundColor: 'transparent' }]} />
        <Text style={[styles.k, styles.totalK, simple && styles.kBig]}>= Jouw prijs</Text>
        <Text style={[styles.v, { fontWeight: '800' }, simple && styles.kBig]} testID="price-total">{ct(total)}</Text>
      </View>
      <Small>
        Alleen de beursprijs verandert elk uur; de rest staat vast. Daarom loont het om te verschuiven naar goedkope uren.
        {beurs < 0 ? ' Vandaag is de beursprijs gemiddeld negatief; in het plaatje telt hij als nul.' : ''} Vaste maandkosten en de vermindering energiebelasting staan niet in deze prijs per kWh.
      </Small>
    </View>
  );
  return card ? <Card>{body}</Card> : body;
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', height: 26, borderRadius: 8, overflow: 'hidden', marginTop: 4, marginBottom: 10, backgroundColor: C.line, gap: 2 },
  seg: { height: '100%' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6, borderTopWidth: 1, borderTopColor: C.line },
  sw: { width: 12, height: 12, borderRadius: 3 },
  k: { fontSize: 15, color: C.ink, fontWeight: '600' },
  kBig: { fontSize: 17 },
  u: { fontSize: 12.5, color: C.muted, marginTop: 1 },
  v: { fontSize: 15, color: C.ink, fontWeight: '700' },
  totalRow: { borderTopWidth: 2, borderTopColor: C.ink },
  totalK: { flex: 1, fontWeight: '800' },
});
