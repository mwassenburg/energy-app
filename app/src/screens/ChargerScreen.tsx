import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, Pressable } from 'react-native';
import { Card, H1, H2, P, Small, Pills, Stat } from '../components/ui';
import { fmt, fmtCt, labelDay, SUPPLIERS } from '../lib';
import { C } from '../theme';
import { byDay, loadCharging, type ZaptecReport } from '../zaptec';

/**
 * Laadpaal (intern tabblad): wat er per uur naar de auto ging en wat dat uur kostte.
 * kWh komt van de Zaptec-laadpaal (energiepunten per sessie, over de klokuren verdeeld),
 * de prijs is de echte EPEX-uurprijs van dat uur, omgerekend naar jouw prijs met de opslag
 * van de leverancier, de energiebelasting en btw.
 */
const PERIODS = [{ v: 7, l: '7 dagen' }, { v: 30, l: '30 dagen' }];

export default function ChargerScreen({ code, supplier }: { code: string; supplier: string }) {
  const [days, setDays] = useState(7);
  const [open, setOpen] = useState<string | null>(null);
  const [data, setData] = useState<ZaptecReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  const load = useCallback(() => {
    setBusy(true);
    loadCharging(code, days, supplier)
      .then((r) => { setData(r); setErr(null); })
      .catch((e) => setErr(String(e?.message ?? e)))
      .finally(() => setBusy(false));
  }, [code, days, supplier]);
  useEffect(() => { load(); }, [load]);

  const dagen = data ? byDay(data.hours) : [];

  return (
    <View>
      <H1>Laadpaal</H1>
      <P muted>
        Per uur wat er naar de auto ging en wat het kostte. kWh van de Zaptec-laadpaal, prijs van de
        beurs (EPEX day-ahead NL){data ? `, omgerekend naar de prijs bij ${data.supplierName}` : ''}.
      </P>
      <View style={{ marginTop: 10 }}>
        <Pills options={PERIODS} value={days} onChange={setDays} />
      </View>

      {busy && !data && <ActivityIndicator color={C.accent} style={{ marginTop: 30 }} />}
      {err && (
        <Card>
          <H2>Niet gelukt</H2>
          <P>{err}</P>
          <Small>
            Staan ZAPTEC_USERNAME en ZAPTEC_PASSWORD al in de Vercel-omgeving? Zonder die twee kan de
            server niet bij de laadpaal.
          </Small>
          <Pressable onPress={load} style={styles.btn}><Text style={styles.btnT}>Opnieuw</Text></Pressable>
        </Card>
      )}

      {data && (
        <>
          <Card>
            <View style={styles.stats}>
              <Stat value={`${data.totals.kwh.toFixed(1).replace('.', ',')} kWh`} label={`geladen in ${days} dagen`} />
              <Stat value={fmt(data.totals.cost)} label="kosten" />
              <Stat value={data.totals.avgAllIn == null ? '–' : fmtCt(data.totals.avgAllIn)} label="gemiddeld per kWh" />
            </View>
            <Small>
              {data.charger ? `Laadpaal: ${data.charger}. ` : ''}{data.totals.hours} uur met laadstroom,
              {' '}{data.sessions.length} sessie{data.sessions.length === 1 ? '' : 's'}.
              {data.totals.estKwh > 0.05
                ? ` Van ${data.totals.kwh.toFixed(1).replace('.', ',')} kWh is ${data.totals.estKwh.toFixed(1).replace('.', ',')} kWh over de uren verdeeld (~): de laadpaal meldde die periode in één keer.`
                : ''}
              {data.priceError ? ` Let op: de uurprijzen laadden niet (${data.priceError}), dus de kosten ontbreken.` : ''}
            </Small>
          </Card>

          {!dagen.length && <Card><P muted>In deze periode is er niet geladen.</P></Card>}

          {dagen.map((d) => (
            <Card key={d.date}>
              <Pressable onPress={() => setOpen(open === d.date ? null : d.date)} accessibilityRole="button">
                <View style={styles.dayHead}>
                  <Text style={styles.dayT}>{labelDay(`${d.date}T12:00:00+02:00`, true)}</Text>
                  <Text style={styles.dayV}>{d.kwh.toFixed(1).replace('.', ',')} kWh · {fmt(d.cost)}</Text>
                </View>
                <Small>{open === d.date ? 'Tik om de uren te verbergen' : 'Tik voor de uren'}</Small>
              </Pressable>
              {open === d.date && (
                <View style={{ marginTop: 8 }}>
                  <View style={styles.trow}>
                    <Text style={[styles.tcell, styles.thead, { textAlign: 'left' }]}>Uur</Text>
                    <Text style={[styles.tcell, styles.thead]}>kWh</Text>
                    <Text style={[styles.tcell, styles.thead]}>Beurs</Text>
                    <Text style={[styles.tcell, styles.thead]}>Jouw prijs</Text>
                    <Text style={[styles.tcell, styles.thead]}>Kosten</Text>
                  </View>
                  {d.hours.map((h) => (
                    <View key={h.time} style={styles.trow}>
                      <Text style={[styles.tcell, { textAlign: 'left' }]}>{h.time.slice(11, 16)}</Text>
                      <Text style={[styles.tcell, styles.tbold, h.est && { color: C.muted }]}>{h.est ? '~' : ''}{h.kwh.toFixed(2).replace('.', ',')}</Text>
                      <Text style={styles.tcell}>{h.price == null ? '–' : fmtCt(h.price)}</Text>
                      <Text style={styles.tcell}>{h.allIn == null ? '–' : fmtCt(h.allIn)}</Text>
                      <Text style={styles.tcell}>{h.cost == null ? '–' : fmt(h.cost)}</Text>
                    </View>
                  ))}
                </View>
              )}
            </Card>
          ))}

          <Card>
            <H2>Sessies</H2>
            {!data.sessions.length && <P muted>Geen sessies in deze periode.</P>}
            {data.sessions.map((s) => (
              <View key={s.id} style={styles.trow}>
                <Text style={[styles.tcell, { flex: 2, textAlign: 'left' }]}>{labelDay(s.start)} {s.start.slice(11, 16)}–{s.end ? s.end.slice(11, 16) : '…'}</Text>
                <Text style={[styles.tcell, styles.tbold]}>{s.kwh.toFixed(1).replace('.', ',')} kWh</Text>
                <Text style={styles.tcell}>{s.user ?? '–'}</Text>
                <Text style={styles.tcell}>{s.detailPoints} punten</Text>
              </View>
            ))}
            <Small>
              "Punten" zijn de energiemetingen die de laadpaal per sessie levert: normaal één per heel uur,
              en daar komen de uren rechtstreeks uit. Staat de auto stil, dan meldt Zaptec die hele periode
              in één punt; die kWh is over de uren verdeeld en staat met een ~ in de tabel. Binnen zo'n
              periode is niet te zien wanneer de stroom precies liep.
            </Small>
          </Card>

          <Small>
            Prijsopbouw: beursprijs + opslag {SUPPLIERS[data.supplier]?.name ?? data.supplier} + energiebelasting,
            daarna btw. Vaste leveringskosten en de teruggave zitten er niet in; die hangen niet aan een uur.
          </Small>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  btn: { backgroundColor: C.accent, borderRadius: 999, paddingVertical: 10, alignItems: 'center', marginTop: 10 },
  btnT: { color: '#fff', fontWeight: '700', fontSize: 15 },
  stats: { flexDirection: 'row', gap: 10 },
  dayHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  dayT: { fontSize: 16, fontWeight: '700', color: C.ink },
  dayV: { fontSize: 15, fontWeight: '700', color: C.accent },
  trow: { flexDirection: 'row', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.line, gap: 6 },
  tcell: { flex: 1, fontSize: 14, color: C.ink, textAlign: 'right' },
  thead: { color: C.muted, fontSize: 11, textTransform: 'uppercase' },
  tbold: { fontWeight: '700', color: C.accent },
});
