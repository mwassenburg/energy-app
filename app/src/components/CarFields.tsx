import React, { useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Pills, Small } from './ui';
import { NumField } from '../screens/PlanScreen';
import { lookupPlate, formatPlate, type PlateInfo } from '../rdw';
import { connectionKwFor, solarWp, SOLAR_DIRS, EMPTY_SOLAR, WP_PER_PANEL, type Profile, type SolarByDir } from '../planner';
import { C } from '../theme';

export const CHARGE_KW = [{ v: 3.7, l: '3,7 kW' }, { v: 7.4, l: '7,4 kW' }, { v: 11, l: '11 kW' }, { v: 22, l: '22 kW' }];
export const AMPS = [16, 25, 35, 40];

// Past het profiel aan op basis van RDW-gegevens. Accu en verbruik alleen overschrijven als RDW ze kent.
export function applyPlate(info: PlateInfo): Partial<Profile> {
  return {
    plate: info.plate, make: info.make, model: info.model, year: info.year, rangeKm: info.rangeKm,
    ...(info.batteryKwhEst ? { batteryKwh: info.batteryKwhEst } : {}),
    ...(info.kwhPer100km ? { kwhPer100km: info.kwhPer100km } : {}),
  };
}

export function PlateLookup({ plate, onResult, onClear }: { plate?: string; onResult: (info: PlateInfo) => void; onClear?: () => void }) {
  const [txt, setTxt] = useState(plate ? formatPlate(plate) : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const info = await lookupPlate(txt);
      if (!info.isElectric) setErr(`${info.make} ${info.model} staat bij de RDW niet als elektrisch of plug-in geregistreerd.`);
      else { onResult(info); setTxt(formatPlate(info.plate)); }
    } catch (e: any) {
      setErr(e?.message ?? 'Ophalen mislukt.');
    } finally { setBusy(false); }
  };
  return (
    <View>
      <Text style={styles.fieldL}>Kenteken</Text>
      <View style={styles.row}>
        <TextInput value={txt} onChangeText={(t) => { setTxt(t.toUpperCase()); if (onClear && !t) onClear(); }} placeholder="XX-999-X" autoCapitalize="characters" autoCorrect={false} maxLength={8} style={[styles.input, { flex: 1, minWidth: 0, width: 0 }]} onSubmitEditing={run} />
        <Pressable onPress={run} disabled={busy || txt.length < 6} style={[styles.btn, { flexShrink: 0 }, (busy || txt.length < 6) && { opacity: 0.5 }]}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnT}>Ophalen</Text>}
        </Pressable>
      </View>
      {err && <Text style={styles.err}>{err}</Text>}
    </View>
  );
}

function ReadOnly({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldL}>{label}</Text>
      <Text style={styles.ro}>{value}</Text>
    </View>
  );
}

export function CarFields({ p, setProfile }: { p: Profile; setProfile: (patch: Partial<Profile>) => void }) {
  const phases = p.phases ?? 3, amps = p.amps ?? 25;
  const setConn = (ph: number, a: number) => setProfile({ phases: ph as 1 | 3, amps: a, connectionKw: connectionKwFor(ph, a) });
  const known = !!p.plate;
  return (
    <View>
      <PlateLookup plate={p.plate} onResult={(info) => setProfile(applyPlate(info))} onClear={() => setProfile({ plate: undefined, make: undefined, model: undefined, year: undefined, rangeKm: undefined })} />
      <Small>{known ? 'Merk, model, bouwjaar en actieradius komen van de RDW en zijn niet aan te passen. Accu is een schatting (actieradius × verbruik); corrigeer hem als je het beter weet.' : 'Vul je kenteken in en we halen merk, model, bouwjaar, verbruik en actieradius op bij de RDW.'}</Small>
      <View style={styles.grid}>
        <ReadOnly label="Merk" value={p.make ?? '–'} />
        <ReadOnly label="Model" value={p.model ?? '–'} />
        <ReadOnly label="Bouwjaar" value={p.year ? String(p.year) : '–'} />
        <ReadOnly label="Actieradius (km)" value={p.rangeKm ? String(p.rangeKm) : '–'} />
        <NumField label="Accu (kWh)" value={p.batteryKwh} onChange={(v) => setProfile({ batteryKwh: v })} />
        <NumField label="Verbruik (kWh/100 km)" value={p.kwhPer100km} onChange={(v) => setProfile({ kwhPer100km: v })} />
      </View>
      <Pills label="Accugezondheid" options={[100, 95, 90, 85, 80, 75].map((v) => ({ v, l: `${v}%` }))} value={p.sohPct ?? 100} onChange={(v) => setProfile({ sohPct: v })} />
      <Small>Bruikbaar: {(p.batteryKwh * ((p.sohPct ?? 100) / 100)).toFixed(0)} kWh. Een accu verliest per jaar ongeveer 1 tot 2% capaciteit; de auto toont de gezondheid vaak onder Accu of Service.</Small>
      <Pills label="Marge" options={[0, 5, 10, 15, 20].map((v) => ({ v, l: `${v}%` }))} value={p.marginPct ?? 10} onChange={(v) => setProfile({ marginPct: v })} />
      <Small>Extra kWh bovenop de berekende behoefte. AC-laden verliest zelf al ±10% tussen stekker en accu; zet hoger als je liever wat ruimer laadt.</Small>
      <Pills label="Laadvermogen AC (kW)" options={CHARGE_KW} value={p.chargeKw} onChange={(v) => setProfile({ chargeKw: v })} />
      <Small>Het laagste van wat je auto en je laadpunt aankunnen. Thuis meestal 3,7 (1-fase 16 A), 7,4 (1-fase 32 A) of 11 kW (3-fase 16 A).</Small>
      <Pills label="Aansluiting thuis" options={[{ v: 1, l: '1-fase' }, { v: 3, l: '3-fase' }]} value={phases} onChange={(v) => setConn(v, amps)} />
      <Pills options={AMPS.map((a) => ({ v: a, l: `${a} A` }))} value={amps} onChange={(v) => setConn(phases, v)} />
      <Small>= {p.connectionKw.toFixed(1).replace('.', ',')} kW beschikbaar. Staat op je meterkast of de factuur van je netbeheerder; de meeste woningen hebben 1x35 A of 3x25 A.</Small>
    </View>
  );
}

export function SolarFields({ p, setProfile }: { p: Profile; setProfile: (patch: Partial<Profile>) => void }) {
  const mode = p.solarMode ?? 'panels';
  const vals: SolarByDir = mode === 'wp' ? { ...EMPTY_SOLAR, ...(p.solarWp ?? {}) } : { ...EMPTY_SOLAR, ...(p.solarPanels ?? {}) };
  const setDir = (d: keyof SolarByDir, v: number) => setProfile(mode === 'wp' ? { solarWp: { ...vals, [d]: v } } : { solarPanels: { ...vals, [d]: v } });
  const total = Object.values(solarWp(p)).reduce((a, b) => a + b, 0);
  const label = (d: string) => d.charAt(0).toUpperCase() + d.slice(1);
  return (
    <View>
      <Pills label="Invoer" options={[{ v: 'panels', l: 'Aantal panelen' }, { v: 'wp', l: 'Vermogen (Wp, geavanceerd)' }]} value={mode} onChange={(v) => setProfile({ solarMode: v as 'panels' | 'wp' })} />
      <View style={styles.grid}>
        {SOLAR_DIRS.map((d) => (
          <NumField key={d} label={`${label(d)} (${mode === 'wp' ? 'Wp' : 'panelen'})`} value={vals[d]} onChange={(v) => setDir(d, v)} />
        ))}
      </View>
      <Small>Totaal {(total / 1000).toFixed(1).replace('.', ',')} kWp{mode === 'panels' ? ` (${WP_PER_PANEL} Wp per paneel)` : ''}. Zuid levert het meest, oost vooral 's ochtends, west 's middags en avonds. WattNu toont hiermee de verwachte opbrengst per uur in de grafiek en op Vandaag, Morgen en Week. Vanaf 1 januari 2027 (einde salderen) wordt zelf gebruiken belangrijker.</Small>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, alignItems: 'stretch' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  field: { flexBasis: '47%', flexGrow: 1, marginTop: 6 },
  fieldL: { fontSize: 12, color: C.muted, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, fontWeight: '600', color: C.ink, backgroundColor: '#fff', letterSpacing: 1 },
  ro: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, fontWeight: '600', color: C.muted, backgroundColor: '#F4F6F3' },
  btn: { backgroundColor: C.ink, borderRadius: 10, paddingHorizontal: 16, justifyContent: 'center' },
  btnT: { color: '#fff', fontWeight: '700' },
  err: { color: C.warn, fontSize: 13, marginTop: 6 },
});
