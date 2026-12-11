import React, { useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Pills, Small } from './ui';
import { NumField } from '../screens/PlanScreen';
import { lookupPlate, formatPlate, type PlateInfo } from '../rdw';
import { connectionKwFor, solarPlaneWp, planesFromSimple, defaultChargeKw, SOLAR_DIRS, EMPTY_SOLAR, WP_PER_PANEL, type Profile, type SolarByDir, type SolarPlane } from '../planner';
import { lookupPostcode } from '../solar';
import { useSettings } from '../settings';
import { C } from '../theme';
import IJkdag from './IJkdag';

// Backlog 3: de autovelden in gewone woorden. Accugezondheid, marge, laadvermogen en aansluiting
// zijn technisch; in de weergave Eenvoudig blijven ze verborgen met verstandige standaardwaarden
// (100% gezondheid, 10% marge, 11 kW of 3,7 kW bij een kleine accu, 3x25 A), in Uitgebreid staan
// ze er als vragen zonder jargon.
export const CHARGE_KW = [{ v: 3.7, l: 'Langzaam (3,7 kW)' }, { v: 7.4, l: 'Gewoon (7,4 kW)' }, { v: 11, l: 'Snel (11 kW)' }, { v: 22, l: 'Heel snel (22 kW)' }];
export const AMPS = [16, 25, 35, 40];
const SOH = [{ v: 100, l: 'Als nieuw' }, { v: 95, l: 'Paar jaar oud (95%)' }, { v: 90, l: 'Ouder (90%)' }, { v: 85, l: 'Oud (85%)' }, { v: 80, l: 'Veel gebruikt (80%)' }, { v: 75, l: 'Versleten (75%)' }];
const MARGIN = [{ v: 0, l: 'Niets' }, { v: 5, l: 'Beetje (5%)' }, { v: 10, l: 'Normaal (10%)' }, { v: 15, l: 'Wat meer (15%)' }, { v: 20, l: 'Ruim (20%)' }];

function useSimple(): boolean {
  try { return useSettings().simple; } catch { return true; }
}

// Past het profiel aan op basis van RDW-gegevens. Accu en verbruik alleen overschrijven als RDW ze kent.
// Het laadvermogen volgt de accugrootte: een plug-in hybride (kleine accu) laadt thuis meestal op 3,7 kW.
export function applyPlate(info: PlateInfo): Partial<Profile> {
  return {
    plate: info.plate, make: info.make, model: info.model, year: info.year, rangeKm: info.rangeKm,
    ...(info.batteryKwhEst ? { batteryKwh: info.batteryKwhEst, chargeKw: defaultChargeKw(info.batteryKwhEst) } : {}),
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

function Q({ children }: { children: React.ReactNode }) { return <Text style={styles.q}>{children}</Text>; }

export function CarFields({ p, setProfile }: { p: Profile; setProfile: (patch: Partial<Profile>) => void }) {
  const simple = useSimple();
  const phases = p.phases ?? 3, amps = p.amps ?? 25;
  const setConn = (ph: number, a: number) => setProfile({ phases: ph as 1 | 3, amps: a, connectionKw: connectionKwFor(ph, a) });
  const known = !!p.plate;
  const usable = p.batteryKwh * ((p.sohPct ?? 100) / 100);
  return (
    <View>
      <PlateLookup plate={p.plate} onResult={(info) => setProfile(applyPlate(info))} onClear={() => setProfile({ plate: undefined, make: undefined, model: undefined, year: undefined, rangeKm: undefined })} />
      <Small>{known ? 'Merk, model, bouwjaar en actieradius komen van de RDW. De accu is een schatting; verbeter hem als je het beter weet.' : 'Vul je kenteken in, dan halen we merk, model, verbruik en actieradius op bij de RDW. Zonder kenteken kun je de accu en het verbruik hieronder zelf invullen.'}</Small>
      <View style={styles.grid}>
        {known && <ReadOnly label="Merk" value={p.make ?? '–'} />}
        {known && <ReadOnly label="Model" value={p.model ?? '–'} />}
        {known && !simple && <ReadOnly label="Bouwjaar" value={p.year ? String(p.year) : '–'} />}
        {known && <ReadOnly label="Actieradius (km)" value={p.rangeKm ? String(p.rangeKm) : '–'} />}
        <NumField label="Accu (kWh)" value={p.batteryKwh} onChange={(v) => setProfile({ batteryKwh: v })} />
        <NumField label="Verbruik (kWh per 100 km)" value={p.kwhPer100km} onChange={(v) => setProfile({ kwhPer100km: v })} />
      </View>
      {simple ? (
        <Small>Een volle accu is ongeveer {p.kwhPer100km > 0 ? Math.round((usable * 100) / p.kwhPer100km / 5) * 5 : 0} km. We rekenen met {String(p.chargeKw).replace('.', ',')} kW laden thuis en wat extra marge; dat is onder Meer › Weergave Uitgebreid aan te passen.</Small>
      ) : (
        <View>
          <Q>Hoe snel laadt de auto thuis?</Q>
          <Pills options={CHARGE_KW} value={p.chargeKw} onChange={(v) => setProfile({ chargeKw: v })} />
          <Small>Staat op je laadpaal of in de auto. Twijfel je? Een gewoon stopcontact is Langzaam, de meeste laadpalen thuis doen Snel (11 kW), plug-in hybrides vaak Langzaam of Gewoon.</Small>
          <Q>Hoeveel extra laden voor de zekerheid?</Q>
          <Pills options={MARGIN} value={p.marginPct ?? 10} onChange={(v) => setProfile({ marginPct: v })} />
          <Small>Een deel van de stroom gaat onderweg naar de accu verloren (ongeveer een tiende). Daarom plannen we standaard iets extra; kies Ruim als je liever zeker weet dat de auto vol is.</Small>
          <Q>Hoe is de conditie van de accu?</Q>
          <Pills options={SOH} value={p.sohPct ?? 100} onChange={(v) => setProfile({ sohPct: v })} />
          <Small>Een accu kan elk jaar iets minder opslaan. Bruikbaar nu: {usable.toFixed(0)} kWh. De auto toont dit vaak onder Accu of Service; weet je het niet, laat dan Als nieuw staan.</Small>
          <Q>Hoe zwaar is je aansluiting thuis?</Q>
          <Pills options={[{ v: 1, l: '1 fase' }, { v: 3, l: '3 fasen' }]} value={phases} onChange={(v) => setConn(v, amps)} />
          <Pills options={AMPS.map((a) => ({ v: a, l: `${a} A` }))} value={amps} onChange={(v) => setConn(phases, v)} />
          <Small>Staat op de hoofdschakelaar in je meterkast, bijvoorbeeld 1x35 A of 3x25 A. Samen {p.connectionKw.toFixed(1).replace('.', ',')} kW; we waarschuwen als laden plus huishouden daar overheen gaat. Twijfel je? Laat het staan.</Small>
        </View>
      )}
    </View>
  );
}

const COMPASS = [{ v: 0, l: 'N' }, { v: 45, l: 'NO' }, { v: 90, l: 'O' }, { v: 135, l: 'ZO' }, { v: 180, l: 'Z' }, { v: 225, l: 'ZW' }, { v: 270, l: 'W' }, { v: 315, l: 'NW' }];
const TILTS = [{ v: 10, l: 'Plat (10°)' }, { v: 20, l: 'Flauw (20°)' }, { v: 35, l: 'Gewoon (35°)' }, { v: 50, l: 'Steil (50°)' }, { v: 60, l: 'Heel steil (60°)' }];

export function SolarFields({ p, setProfile }: { p: Profile; setProfile: (patch: Partial<Profile>) => void }) {
  const mode = p.solarMode ?? 'panels';
  const vals: SolarByDir = mode === 'wp' ? { ...EMPTY_SOLAR, ...(p.solarWp ?? {}) } : { ...EMPTY_SOLAR, ...(p.solarPanels ?? {}) };
  const setDir = (d: keyof SolarByDir, v: number) => setProfile(mode === 'wp' ? { solarWp: { ...vals, [d]: v } } : { solarPanels: { ...vals, [d]: v } });
  const total = solarPlaneWp(p).reduce((a, x) => a + x.wp, 0);
  const label = (d: string) => d.charAt(0).toUpperCase() + d.slice(1);
  const setMode = (v: string) => {
    if (v === 'planes' && !(p.solarPlanes ?? []).length) setProfile({ solarMode: 'planes', solarPlanes: planesFromSimple(p) });
    else setProfile({ solarMode: v as 'panels' | 'wp' | 'planes' });
  };
  return (
    <View>
      <Pills label="Invoer" options={[{ v: 'panels', l: 'Aantal panelen' }, { v: 'planes', l: 'Per dakvlak (nauwkeurig)' }, { v: 'wp', l: 'Vermogen (Wp)' }]} value={mode} onChange={setMode} />
      {mode === 'planes' ? (
        <PlaneFields p={p} setProfile={setProfile} />
      ) : (
        <View style={styles.grid}>
          {SOLAR_DIRS.map((d) => (
            <NumField key={d} label={`${label(d)} (${mode === 'wp' ? 'Wp' : 'panelen'})`} value={vals[d]} onChange={(v) => setDir(d, v)} />
          ))}
        </View>
      )}
      <Small>Totaal {(total / 1000).toFixed(1).replace('.', ',')} kWp{mode === 'panels' ? ` (${WP_PER_PANEL} Wp per paneel, dakhelling 35°)` : ''}. Zuid levert het meest, oost vooral 's ochtends, west 's middags en avonds. {mode !== 'planes' ? 'Liggen je panelen op meerdere dakvlakken, plat of juist steil? Kies dan Per dakvlak, dat scheelt veel in de verwachting. ' : ''}Vanaf 1 januari 2027 (einde salderen) wordt zelf gebruiken belangrijker.</Small>
      <SolarPlace p={p} setProfile={setProfile} />
      {total > 0 && <IJkdag p={p} setProfile={setProfile} />}
    </View>
  );
}

function PlaneFields({ p, setProfile }: { p: Profile; setProfile: (patch: Partial<Profile>) => void }) {
  const planes = p.solarPlanes ?? [];
  const setPlane = (i: number, patch: Partial<SolarPlane>) => setProfile({ solarPlanes: planes.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <View>
      {planes.map((x, i) => (
        <View key={i} style={styles.plane}>
          <View style={styles.planeHead}>
            <Text style={styles.q}>Dakvlak {i + 1}</Text>
            {planes.length > 1 && <Pressable onPress={() => setProfile({ solarPlanes: planes.filter((_, j) => j !== i) })}><Text style={styles.link}>Verwijderen</Text></Pressable>}
          </View>
          <View style={styles.grid}>
            <NumField label="Aantal panelen" value={x.panels} onChange={(v) => setPlane(i, { panels: v })} />
            <NumField label="Wp per paneel" value={x.wpPerPanel} onChange={(v) => setPlane(i, { wpPerPanel: v })} />
          </View>
          <Pills label="Richting" options={COMPASS} value={x.azimuth} onChange={(v) => setPlane(i, { azimuth: v })} />
          <Pills label="Helling" options={TILTS} value={x.tilt} onChange={(v) => setPlane(i, { tilt: v })} />
          <View style={styles.grid}>
            <NumField label="Richting precies (graden)" value={x.azimuth} onChange={(v) => setPlane(i, { azimuth: Math.max(0, Math.min(360, v)) })} />
            <NumField label="Helling precies (graden)" value={x.tilt} onChange={(v) => setPlane(i, { tilt: Math.max(0, Math.min(90, v)) })} />
          </View>
        </View>
      ))}
      <Pressable onPress={() => setProfile({ solarPlanes: [...planes, { panels: 0, wpPerPanel: planes[0]?.wpPerPanel ?? WP_PER_PANEL, azimuth: 180, tilt: 35 }] })} style={{ marginTop: 10 }}>
        <Text style={styles.link}>+ Dakvlak toevoegen</Text>
      </Pressable>
      <Small>Richting in graden: noord 0, oost 90, zuid 180, west 270 (west-noordwest is ongeveer 290). Het Wp per paneel staat op het typeplaatje of de offerte. Panelen op een platdak staan meestal op een stellage van 10 tot 15 graden.</Small>
      <View style={styles.grid}>
        <NumField label="Max. vermogen omvormer (kW, 0 = geen)" value={p.solarMaxKw ?? 0} onChange={(v) => setProfile({ solarMaxKw: Math.max(0, v) })} />
      </View>
      <Small>Staat op de omvormer of de offerte. Met micro-omvormers: aantal keer het maximum per stuk, bijvoorbeeld 19 Enphase IQ8PLUS × 0,29 = 5,5 kW. Weet je het niet, laat dan 0 staan.</Small>
    </View>
  );
}

/**
 * Postcode: voor het weer bij jou in de buurt, en later voor je netbeheerder en de nettarieven (21).
 *
 * Backlog 64: de postcode wordt nu wel bewaard, maar alleen op dit toestel (net als de rest van je
 * instellingen). Naar een server gaat niet meer dan de locatie afgerond op ongeveer een kilometer.
 * Dit herziet het besluit bij 39 om de postcode helemaal niet te bewaren: zonder postcode is de
 * netbeheerder niet op te zoeken (via de EAN-codeboek-route).
 */
function SolarPlace({ p, setProfile }: { p: Profile; setProfile: (patch: Partial<Profile>) => void }) {
  const [txt, setTxt] = useState(p.postcode ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const schoon = txt.replace(/\s/g, '').toUpperCase();
  const run = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await lookupPostcode(txt);
      setProfile({ solarLat: r.lat, solarLon: r.lon, solarPlace: r.place, postcode: schoon });
    } catch (e: any) { setErr(e?.message ?? 'Opzoeken mislukt.'); }
    finally { setBusy(false); }
  };
  const wissen = () => { setProfile({ solarLat: undefined, solarLon: undefined, solarPlace: undefined, postcode: undefined }); setTxt(''); };
  return (
    <View style={{ marginTop: 10 }}>
      <Text style={styles.fieldL}>Postcode (voor het weer bij jou in de buurt)</Text>
      <View style={styles.row}>
        <TextInput value={txt} onChangeText={(t) => setTxt(t.toUpperCase())} placeholder="1234 AB" autoCapitalize="characters" autoCorrect={false} maxLength={7} style={[styles.input, { flex: 1, minWidth: 0, width: 0 }]} onSubmitEditing={run} />
        <Pressable onPress={run} disabled={busy || schoon.length < 6} style={[styles.btn, { flexShrink: 0 }, (busy || schoon.length < 6) && { opacity: 0.5 }]}>
          {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnT}>Opslaan</Text>}
        </Pressable>
      </View>
      {err && <Text style={styles.err}>{err}</Text>}
      <Small>
        {p.solarPlace ? `We rekenen met het weer rond ${p.solarPlace}. ` : 'Nu rekenen we met het weer in het midden van Nederland. '}
        Je postcode blijft op dit toestel staan; we hebben hem later nodig om je netbeheerder en de nettarieven op te zoeken. Naar een server gaat niet meer dan een locatie afgerond op ongeveer een kilometer.
      </Small>
      {(p.solarPlace || p.postcode) && <Pressable onPress={wissen}><Text style={styles.link}>Postcode en locatie wissen</Text></Pressable>}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, alignItems: 'stretch' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  field: { flexBasis: '47%', flexGrow: 1, marginTop: 6 },
  fieldL: { fontSize: 12, color: C.muted, marginBottom: 4 },
  q: { fontSize: 15, fontWeight: '700', color: C.ink, marginTop: 12 },
  input: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, fontWeight: '600', color: C.ink, backgroundColor: '#fff', letterSpacing: 1 },
  ro: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, fontWeight: '600', color: C.muted, backgroundColor: '#F4F6F3' },
  btn: { backgroundColor: C.ink, borderRadius: 10, paddingHorizontal: 16, justifyContent: 'center' },
  btnT: { color: '#fff', fontWeight: '700' },
  err: { color: C.warn, fontSize: 13, marginTop: 6 },
  plane: { borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12, marginTop: 10 },
  planeHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  link: { color: C.accent, fontWeight: '700', fontSize: 14, marginTop: 6 },
});
