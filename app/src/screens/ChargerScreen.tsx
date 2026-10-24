import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, StyleSheet, ActivityIndicator, Pressable } from 'react-native';
import { Card, H1, H2, P, Small, Pills, Stat } from '../components/ui';
import { fmt, fmtCt, labelDay, SUPPLIERS } from '../lib';
import { fmtDay, fmtTime, eur } from '../plans';
import { applyRealised, reconcile, type Realisation } from '../realised';
import { useSettings } from '../settings';
import { load, save } from '../store';
import { C } from '../theme';
import { byDay, loadCharging, type ZaptecReport } from '../zaptec';
import { session } from '../intern';

/**
 * Laadpaal (intern tabblad): wat er per uur naar de auto ging en wat dat uur kostte.
 * kWh komt van de Zaptec-laadpaal (energiepunten per sessie, over de klokuren verdeeld),
 * de prijs is de echte EPEX-uurprijs van dat uur, omgerekend naar jouw prijs met de opslag
 * van de leverancier, de energiebelasting en btw.
 */
const PERIODS = [{ v: 7, l: '7 dagen' }, { v: 30, l: '30 dagen' }];

/**
 * "10:00–11:00": een rij is het hele klokuur, niet het moment waarop het begint. Het einde komt uit
 * de klok van Amsterdam, zodat de dagen van de zomertijdwissel kloppen: eind maart staat er
 * "01:00–03:00", en eind oktober leest het dubbele uur als "02:00–02:00" (van 02:00 zomertijd naar
 * 02:00 wintertijd). Die ene rij per jaar ziet er vreemd uit, maar klopt.
 */
const uurLabel = (iso: string) =>
  `${iso.slice(11, 16)}–${new Intl.DateTimeFormat('nl-NL', { timeZone: 'Europe/Amsterdam', hour: '2-digit', minute: '2-digit' }).format(new Date(Date.parse(iso) + 3600_000))}`;

export default function ChargerScreen({ supplier, onLoggedOut }: { supplier: string; onLoggedOut?: () => void }) {
  const { ledger, setLedger } = useSettings();
  const [days, setDays] = useState(7);
  const [open, setOpen] = useState<string | null>(null);
  const [user, setUser] = useState<string>(() => load<{ u: string }>('wattnu.intern.user', { u: '' }).u);
  const kiesUser = (u: string) => { setUser(u); save('wattnu.intern.user', { u }); };
  const [data, setData] = useState<ZaptecReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  const haal = useCallback(() => {
    setBusy(true);
    loadCharging(days, supplier, user)
      .then((r) => { setData(r); setErr(null); })
      .catch((e) => { setErr(String(e?.message ?? e)); if (!session()) onLoggedOut?.(); })
      .finally(() => setBusy(false));
  }, [days, supplier, user, onLoggedOut]);
  useEffect(() => { haal(); }, [haal]);

  // Alles wat de laadpaal aflevert gaat op dezelfde rekening, van wie de sessie ook was, dus meet de
  // besparing standaard over alle gebruikers. Filter je hierboven op een naam, dan meet die naam.
  useEffect(() => {
    if (!data) return;
    setLedger((l) => applyRealised(l, data));
  }, [data, setLedger]);

  const dagen = data ? byDay(data.hours) : [];
  const plannen = useMemo<Realisation[]>(() => (data ? reconcile(ledger, data) : []), [ledger, data]);
  const gemeten = plannen.filter((r) => r.state === 'measured' || r.state === 'nothing' || r.state === 'outside');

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
      {data && data.users.length > 1 && (
        <View style={{ marginTop: 8 }}>
          <Pills
            label="Wie laadde er?"
            options={[{ v: '', l: 'Iedereen' }, ...data.users.map((u) => ({ v: u.name ?? '', l: `${u.name ?? 'onbekend'} (${u.kwh.toFixed(0)} kWh)` }))]}
            value={user}
            onChange={kiesUser}
          />
        </View>
      )}

      {busy && !data && <ActivityIndicator color={C.accent} style={{ marginTop: 30 }} />}
      {err && (
        <Card>
          <H2>Niet gelukt</H2>
          <P>{err}</P>
          <Small>
            Staan ZAPTEC_USERNAME en ZAPTEC_PASSWORD al in de Vercel-omgeving? Zonder die twee kan de
            server niet bij de laadpaal.
          </Small>
          <Pressable onPress={haal} style={styles.btn}><Text style={styles.btnT}>Opnieuw</Text></Pressable>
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
                    <Text style={[styles.tcell, styles.thead, styles.tuur]}>Uur</Text>
                    <Text style={[styles.tcell, styles.thead]}>kWh</Text>
                    <Text style={[styles.tcell, styles.thead]}>Beurs</Text>
                    <Text style={[styles.tcell, styles.thead]}>Jouw prijs</Text>
                    <Text style={[styles.tcell, styles.thead]}>Kosten</Text>
                  </View>
                  {d.hours.map((h) => (
                    <View key={h.time} style={styles.trow}>
                      <Text style={[styles.tcell, styles.tuur]}>{uurLabel(h.time)}</Text>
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
            <H2>Besparing per plan</H2>
            <P muted>
              {data.user
                ? `Alleen de uren van ${data.user}; kies hierboven "Iedereen" voor de hele laadpaal.`
                : 'Alle uren van de laadpaal, van wie de sessie ook was: het gaat om één rekening. Filter hierboven op een naam om het per persoon te zien.'}
            </P>
            {!gemeten.length && <P muted>Geen bevestigde laadplannen in deze periode.</P>}
            {gemeten.map((r) => (
              <View key={r.entry.id} style={styles.plan}>
                <View style={styles.planHead}>
                  <Text style={styles.planT}>{fmtDay(r.entry.deadlineMs)} {fmtTime(r.entry.deadlineMs)} · plan {r.entry.needKwh.toFixed(0)} kWh{r.entry.auto ? ' · routine' : ''}</Text>
                  <Text style={[styles.planV, r.state !== 'measured' && { color: C.muted }]}>
                    {r.state === 'measured' ? eur(r.saving) : r.state === 'nothing' ? 'niets gemeten' : 'buiten periode'}
                  </Text>
                </View>
                {r.state === 'outside' ? (
                  <Small>Dit plan valt (deels) buiten de opgevraagde periode of loopt nog; kies een langere periode om het te meten.</Small>
                ) : (
                  <>
                    <View style={styles.trow}>
                      <Text style={[styles.tcell, styles.thead, { textAlign: 'left' }]}>Gemeten</Text>
                      <Text style={[styles.tcell, styles.thead]}>Werkelijk</Text>
                      <Text style={[styles.tcell, styles.thead]}>Meteen laden</Text>
                      <Text style={[styles.tcell, styles.thead]}>Vooraf gedacht</Text>
                    </View>
                    <View style={styles.trow}>
                      <Text style={[styles.tcell, { textAlign: 'left' }]}>{r.m.kwh.toFixed(1).replace('.', ',')} kWh in {r.m.hours} uur</Text>
                      <Text style={[styles.tcell, styles.tbold]}>{fmt(r.m.cost)}</Text>
                      <Text style={styles.tcell}>{fmt(r.m.kwh * r.m.naivePerKwh)}</Text>
                      <Text style={styles.tcell}>{fmt(r.entry.plannedSaving)}</Text>
                    </View>
                    <Small>
                      Tegen {fmtCt(r.m.naivePerKwh)} per kWh als je bij aankomst meteen was gaan laden (de prijs die
                      het plan daarvoor rekende), toegepast op wat er echt in ging.
                      {r.m.estKwh > 0.05
                        ? ` Daarnaast ${r.m.estKwh.toFixed(1).replace('.', ',')} kWh in uren die de laadpaal in één keer meldde (~): die zijn over de uren verdeeld, geen harde meting, en tellen hier niet mee. Mét die uren zou de besparing ${eur((r.state === 'measured' ? r.saving : 0) + r.m.estSaving)} zijn.`
                        : ' Alle kWh in deze periode zijn per uur gemeten.'}
                      {r.m.missingPrice ? ' Van minstens één uur miste de beursprijs, dus dit bedrag is een ondergrens.' : ''}
                      {r.state === 'nothing' ? ' Het plan staat op "geladen", maar in deze periode liep er geen stroom naar de auto onder deze naam. De besparing staat daarom op nul.' : ''}
                    </Small>
                  </>
                )}
              </View>
            ))}
            <Small>
              De besparing komt uit de uren van de laadpaal in en rond het plan (vanaf het eerste venster, tot
              even na het klaar-moment), tegen de echte beursprijs van dat uur. Elk uur gaat naar maximaal één
              plan. Overgeslagen plannen blijven op nul staan: niets geladen is geen gemiste besparing.
            </Small>
          </Card>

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
  tuur: { flex: 1.5, textAlign: 'left' }, // "10:00–11:00" moet op een telefoon op één regel passen
  tbold: { fontWeight: '700', color: C.accent },
  plan: { marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: C.line },
  planHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 },
  planT: { flex: 1, fontSize: 14, color: C.ink },
  planV: { fontSize: 15, fontWeight: '800', color: C.accent },
});
