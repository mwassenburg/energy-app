import React, { useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator } from 'react-native';
import { Pills, Small } from './ui';
import { solarPlaneWp, type Profile } from '../planner';
import { fetchDay, fitCalib, suggestClearDay, calibActive, parseDate, PR_DEFAULT } from '../ijkdag';
import { C } from '../theme';

// IJkdag: de gebruiker vult per uur de opbrengst van zijn beste dag in; wij zoeken de instraling van die
// dag op en passen verliesfactor, richting, helling en plafond aan. Zie src/ijkdag.ts.

const LAT = 52.1, LON = 5.18; // zelfde terugval als src/solar.ts
const FIRST = 5, LAST = 21; // uren die we vragen (05:00 tot 22:00, zomertijd)
const nl = (v: number, d = 1) => v.toFixed(d).replace('.', ',');
const DIRS = ['N', 'NO', 'O', 'ZO', 'Z', 'ZW', 'W', 'NW'];
const dirName = (a: number) => DIRS[Math.round((((a % 360) + 360) % 360) / 45) % 8];

const showDate = (isoDate: string) => isoDate.split('-').reverse().join('-');

export default function IJkdag({ p, setProfile }: { p: Profile; setProfile: (patch: Partial<Profile>) => void }) {
  const c = p.solarCalib;
  const [date, setDate] = useState(c ? showDate(c.date) : '');
  const [vals, setVals] = useState<string[]>(() => Array.from({ length: 24 }, (_, h) => (c?.hours[h] != null ? nl(c.hours[h] as number) : '')));
  const [busy, setBusy] = useState<'' | 'fit' | 'suggest'>('');
  const [err, setErr] = useState<string | null>(null);
  const planes = solarPlaneWp(p);
  const wp = planes.reduce((a, x) => a + x.wp, 0);
  const lat = p.solarLat ?? LAT, lon = p.solarLon ?? LON;

  const suggest = async () => {
    setBusy('suggest'); setErr(null);
    try { setDate(showDate(await suggestClearDay(lat, lon))); } catch (e: any) { setErr(e?.message ?? 'Opzoeken mislukt.'); }
    finally { setBusy(''); }
  };

  const run = async () => {
    setErr(null);
    const d = parseDate(date);
    if (!d) { setErr('Vul de datum in zoals 25-06-2026.'); return; }
    if (wp <= 0) { setErr('Vul eerst je panelen in.'); return; }
    const hours = vals.map((v) => { const x = parseFloat(v.replace(',', '.')); return v.trim() === '' || isNaN(x) ? null : Math.max(0, x); });
    setBusy('fit');
    try {
      const irr = await fetchDay(lat, lon, d);
      const fit = fitCalib({ irr, lat, lon, planes, maxKw: p.solarMaxKw && p.solarMaxKw > 0 ? p.solarMaxKw : 0, obs: hours });
      setProfile({ solarCalib: { ...fit, date: d, wp, hours, use: true, at: new Date().toISOString() } });
    } catch (e: any) { setErr(e?.message ?? 'IJken mislukt.'); }
    finally { setBusy(''); }
  };

  const active = calibActive(c, wp);
  const stale = !!c && c.wp !== wp;
  const sumObs = c ? c.hours.reduce<number>((a, x) => a + (x ?? 0), 0) : 0;

  return (
    <View style={{ marginTop: 14 }} testID="ijkdag">
      <Text style={styles.q}>IJkdag: maak de verwachting passend voor jouw dak</Text>
      <Small>
        Zoek in de app van je omvormer de dag met de hoogste opbrengst op, meestal een heldere dag in mei, juni of juli. Vul de datum in en per uur wat je panelen leverden in kWh (staat er alleen een vermogen in kW, neem dan de waarde halverwege het uur). Wij zoeken op hoeveel zon er die dag bij jou was en stellen de verwachting daarop af: hoeveel je panelen echt halen, hoe ze liggen en of je omvormer aftopt.
      </Small>
      <Text style={styles.fieldL}>Datum (dd-mm-jjjj)</Text>
      <View style={styles.row}>
        <TextInput value={date} onChangeText={setDate} placeholder="25-06-2026" autoCorrect={false} maxLength={10} style={[styles.input, { flex: 1, minWidth: 0, width: 0 }]} testID="ijkdag-datum" />
        <Pressable onPress={suggest} disabled={!!busy} style={[styles.btnGhost, !!busy && { opacity: 0.5 }]}>
          {busy === 'suggest' ? <ActivityIndicator color={C.ink} /> : <Text style={styles.btnGhostT}>Stel een heldere dag voor</Text>}
        </Pressable>
      </View>
      <Small>Weet je de beste dag niet? Dan kiezen wij de zonnigste dag van afgelopen zomer bij jou in de buurt; zoek die op in je omvormer-app.</Small>
      <View style={styles.grid}>
        {Array.from({ length: LAST - FIRST + 1 }, (_, j) => FIRST + j).map((h) => (
          <View key={h} style={styles.cell}>
            <Text style={styles.fieldL}>{String(h).padStart(2, '0')}–{String(h + 1).padStart(2, '0')} uur</Text>
            <TextInput value={vals[h]} keyboardType="decimal-pad" inputMode="decimal" placeholder="kWh" style={styles.input} testID={`ijkdag-uur-${h}`}
              onChangeText={(t) => setVals((v) => v.map((x, i) => (i === h ? t : x)))} />
          </View>
        ))}
      </View>
      <Pressable onPress={run} disabled={!!busy} style={[styles.btn, !!busy && { opacity: 0.5 }]} testID="ijkdag-ijken">
        {busy === 'fit' ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnT}>IJken</Text>}
      </Pressable>
      {err && <Text style={styles.err}>{err}</Text>}

      {c && (
        <View style={styles.box} testID="ijkdag-uitkomst">
          <Text style={styles.boxH}>IJking van {showDate(c.date)}</Text>
          {stale && <Text style={styles.err}>Je hebt je panelen sindsdien aangepast. Deze ijking telt niet mee tot je opnieuw ijkt.</Text>}
          <Text style={styles.line}>
            Je panelen halen {nl(c.factor * 100, 0)}% van wat het zonlicht theoretisch geeft (we rekenden met {nl(PR_DEFAULT * 100, 0)}%).
            {c.azimuth != null && c.tilt != null ? ` Ze gedragen zich als een dak op ${dirName(c.azimuth)} (${Math.round(c.azimuth)}°) met een helling van ${Math.round(c.tilt)}°.` : ' Je panelen liggen op meerdere richtingen; die houden we zoals je ze invulde.'}
            {c.maxKw ? ` Je omvormer topt af rond ${nl(c.maxKw)} kW.` : ''}
          </Text>
          <Text style={styles.line}>Op die dag: ingevuld {nl(sumObs)} kWh, eerst berekend {nl(c.before.reduce((a, x) => a + x, 0))} kWh, na ijking {nl(c.after.reduce((a, x) => a + x, 0))} kWh. Afwijking per uur: eerst {c.fitPctBefore}%, nu {c.fitPct}%.</Text>
          <View style={styles.table}>
            <View style={styles.tr}><Text style={[styles.td, styles.th]}>Uur</Text><Text style={[styles.td, styles.th]}>Jij</Text><Text style={[styles.td, styles.th]}>Eerst</Text><Text style={[styles.td, styles.th]}>Nu</Text></View>
            {c.hours.map((v, h) => (v == null && c.after[h] < 0.05 ? null : (
              <View key={h} style={styles.tr}>
                <Text style={styles.td}>{String(h).padStart(2, '0')}</Text>
                <Text style={styles.td}>{v == null ? '–' : nl(v)}</Text>
                <Text style={styles.td}>{nl(c.before[h])}</Text>
                <Text style={styles.td}>{nl(c.after[h])}</Text>
              </View>
            )))}
          </View>
          <Pills label="IJking gebruiken in de verwachting" options={[{ v: 'yes', l: 'Aan' }, { v: 'no', l: 'Uit' }]} value={c.use ? 'yes' : 'no'} onChange={(v) => setProfile({ solarCalib: { ...c, use: v === 'yes' } })} />
          <Small>{active ? 'De verwachting in de grafiek en bij je laadplan rekent nu met deze ijking.' : 'De verwachting rekent nu zonder ijking.'} Wat je hier invult blijft op dit toestel.</Small>
          <Pressable onPress={() => setProfile({ solarCalib: undefined })}><Text style={styles.link}>IJking wissen</Text></Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  q: { fontSize: 15, fontWeight: '700', color: C.ink, marginTop: 12 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'stretch' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  cell: { width: '31%' },
  fieldL: { fontSize: 12, color: C.muted, marginBottom: 4, marginTop: 6 },
  input: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 15, fontWeight: '600', color: C.ink, backgroundColor: '#fff' },
  btn: { backgroundColor: C.ink, borderRadius: 10, paddingVertical: 12, alignItems: 'center', marginTop: 12 },
  btnT: { color: '#fff', fontWeight: '700' },
  btnGhost: { borderWidth: 1, borderColor: C.line, borderRadius: 10, paddingHorizontal: 12, justifyContent: 'center', backgroundColor: C.card, flexShrink: 0 },
  btnGhostT: { color: C.ink, fontWeight: '700', fontSize: 13 },
  err: { color: C.warn, fontSize: 13, marginTop: 6 },
  box: { borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 12, marginTop: 12 },
  boxH: { fontSize: 14, fontWeight: '700', color: C.ink },
  line: { fontSize: 14, color: C.ink, marginTop: 6, lineHeight: 20 },
  table: { marginTop: 8 },
  tr: { flexDirection: 'row' },
  td: { flex: 1, fontSize: 13, color: C.ink, paddingVertical: 2 },
  th: { fontWeight: '700', color: C.muted },
  link: { color: C.accent, fontWeight: '700', fontSize: 14, marginTop: 8 },
});
