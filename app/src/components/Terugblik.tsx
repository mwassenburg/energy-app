import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { Card, H2, P, Small, Pills } from './ui';
import { useSettings } from '../settings';
import { allIn } from '../lib';
import { usableKwh, type Profile } from '../planner';
import { C } from '../theme';

const BASE = (process.env.EXPO_PUBLIC_API_BASE ?? '').replace(/\/$/, '');
export const KM_OPTIONS = [5000, 8000, 12000, 16000, 20000, 30000];
export const DEFAULT_KM = 12000;
const eur0 = (v: number) => `€ ${Math.round(v)}`;
const eur2 = (v: number) => `€ ${v.toFixed(2).replace('.', ',')}`;
const km = (v: number) => `${v.toLocaleString('nl-NL')} km`;
const MAAND = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

type Result = { kwhPerYear: number; sessionKwh: number; sessionsPerYear: number; days: number; savingPerKwh: number; savingPerYear: number; savingPerSession: number; naiveBeursPerKwh: number; from: string; to: string; bestMonth?: { month: string; savingPerKwh: number } | null };

export function useTerugblik(p: Profile, kmPerYear: number): { r: Result | null; err: string | null; busy: boolean } {
  const [r, setR] = useState<Result | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const q = new URLSearchParams({ km: String(kmPerYear), kwh100: String(p.kwhPer100km), margin: String(p.marginPct ?? 10), kw: String(p.chargeKw), usable: String(Math.round(usableKwh(p))) }).toString();
  useEffect(() => {
    let live = true;
    setBusy(true); setErr(null);
    fetch(`${BASE}/api/terugblik?${q}`)
      .then(async (res) => { const j = await res.json(); if (!res.ok) throw new Error(j?.error ?? `fout ${res.status}`); return j; })
      .then((j) => { if (live) setR(j); })
      .catch((e) => { if (live) setErr(e?.message ?? 'Niet gelukt.'); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [q]);
  return { r, err, busy };
}

/**
 * Backlog 57: "Nog niet overtuigd?" zonder upload. Kies je kilometers per jaar; we rekenen elke dag van het
 * afgelopen jaar één laadbeurt: inpluggen om 18:00 en meteen laden, tegenover de goedkoopste uren tot 07:00.
 */
export default function TerugblikCard({ compact = false }: { compact?: boolean }) {
  const { s, setProfile, simple } = useSettings();
  const p = s.profile;
  const kmYear = p.kmPerYear ?? DEFAULT_KM;
  const { r, err, busy } = useTerugblik(p, kmYear);
  const pct = r ? Math.round((100 * r.savingPerKwh) / Math.max(0.01, allIn(r.naiveBeursPerKwh, p.supplier))) : null;
  return (
    <Card style={styles.card} testID="terugblik">
      <H2>Wat had slim laden je opgeleverd?</H2>
      <Pills label="Hoeveel rijd je per jaar?" options={KM_OPTIONS.map((v) => ({ v, l: km(v) }))} value={KM_OPTIONS.includes(kmYear) ? kmYear : DEFAULT_KM} onChange={(v) => setProfile({ kmPerYear: v })} />
      {busy && !r && <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center', marginTop: 6 }}><ActivityIndicator color={C.accent} /><P muted>Een jaar aan prijzen doorrekenen…</P></View>}
      {err && !r && <P muted>De prijzen van het afgelopen jaar zijn nu niet op te halen. Probeer het later nog eens.</P>}
      {r && (
        <View style={busy ? { opacity: 0.6 } : undefined}>
          <Text style={[styles.big, simple && styles.bigSimple]} testID="terugblik-bedrag">Ongeveer {eur0(r.savingPerYear)} per jaar</Text>
          <P>
            Met {km(kmYear)} laad je zo'n {Math.round(r.kwhPerYear)} kWh per jaar, in ongeveer {Math.round(r.sessionsPerYear)} laadbeurten.
            Met WattNu was elke laadbeurt gemiddeld {eur2(r.savingPerSession)} goedkoper{pct != null ? `, ${pct}% minder dan meteen laden` : ''}.
          </P>
          {r.savingPerKwh < 0.005 && <Small>Bij laden op {String(p.chargeKw).replace('.', ',')} kW vult een laadbeurt bijna de hele nacht; dan valt er tussen 18:00 en 07:00 weinig te kiezen.</Small>}
          {!compact && !simple && r.bestMonth && <Small>Het meeste haalde je in {MAAND[parseInt(r.bestMonth.month.slice(5, 7), 10) - 1]}: {(r.bestMonth.savingPerKwh * 100).toFixed(1).replace('.', ',')} ct per kWh goedkoper.</Small>}
          <Small>
            Aanname: je zet de auto om 18:00 aan de lader en hij moet om 07:00 klaar zijn. We rekenen met de echte uurprijzen van {r.days} dagen ({r.from.slice(8, 10)}-{r.from.slice(5, 7)}-{r.from.slice(0, 4)} tot nu) en je auto ({String(p.kwhPer100km).replace('.', ',')} kWh per 100 km, laden op {String(p.chargeKw).replace('.', ',')} kW). Staat de auto eerder of langer thuis, dan bespaar je meer.
          </Small>
        </View>
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#F2FAF5', borderColor: '#CBE6D6' },
  big: { fontSize: 28, fontWeight: '800', color: C.accent, letterSpacing: -0.5, marginTop: 4, marginBottom: 4 },
  bigSimple: { fontSize: 32 },
});
