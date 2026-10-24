// Backlog 62: Meer › Mijn overzicht. "Totaal geladen in kWh en kosten / Gemiddelde prijs per kWh /
// Goedkoopste laadbeurt per kWh (datum) / Totaal ERE verdiend en geschatte waarde" (Joris, 19 okt).
//
// Twee bronnen, zoals Mattijs op 24 okt besloot (beide tonen):
//   gemeten    uren van de laadpaal, via de koppeling (D16). Die staan er gewoon.
//   geschat    plannen die je op "geladen" zette, zonder meting. Daar staat "≈" voor, want het is
//              wat het plan vooraf zei, niet wat er echt in ging.
//
// ERE: hoeveel je aan Energie-Registratie-Eenheden verdient hangt af van met wie je het regelt.
// Daarom is de prijs per kWh hier een zichtbare aanname die je zelf kiest; verkoop je je ERE al via
// een partij als Lekkerladen, dan is hun uitkering het echte getal en dit alleen een indicatie.
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { H2, P, Small, Pills, Stat } from './ui';
import { useSettings } from '../settings';
import { labelDay } from '../lib';
import { C } from '../theme';
import { ERE_DEFAULT_CT, ERE_OPTIONS, kwhLabel as kwh, overview, type Side } from '../overview';

export { ERE_DEFAULT_CT, ERE_OPTIONS } from '../overview';
export { overview, overviewSummary } from '../overview';

const eur0 = (v: number) => `€ ${Math.round(v)}`;
const eur2 = (v: number) => `€ ${v.toFixed(2).replace('.', ',')}`;
const ct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} ct`;

function SideBlock({ side, title, tilde, note }: { side: Side; title: string; tilde: boolean; note?: string }) {
  if (side.sessions === 0) return null;
  const pre = tilde ? '≈ ' : '';
  return (
    <View style={styles.block}>
      <Text style={styles.blockT}>{title}</Text>
      <View style={styles.row}>
        <Stat value={`${pre}${kwh(side.kwh)}`} label={`geladen in ${side.sessions} ${side.sessions === 1 ? 'laadbeurt' : 'laadbeurten'}`} />
        <Stat value={`${pre}${eur0(side.cost)}`} label="aan stroom" />
        <Stat value={`${pre}${side.kwh > 0 ? ct(side.cost / side.kwh) : '–'}`} label="gemiddeld per kWh" />
      </View>
      {side.cheapest && (
        <Small>
          Goedkoopste laadbeurt: {pre}{ct(side.cheapest.perKwh)} per kWh op {labelDay(side.cheapest.date + 'T12:00:00')} ({kwh(side.cheapest.kwh)}).
        </Small>
      )}
      {note && <Small>{note}</Small>}
    </View>
  );
}

export default function OverviewPanel() {
  const { s, set, ledger } = useSettings();
  const o = overview(ledger);
  const total = o.measured.kwh + o.estimated.kwh;
  const ereCt = s.ereCtPerKwh ?? ERE_DEFAULT_CT;
  const ereValue = (total * ereCt) / 100;

  if (o.measured.sessions === 0 && o.estimated.sessions === 0) {
    return (
      <View>
        <P muted>Nog geen laadbeurten. Maak een laadplan op het tabblad Laadplan en zet hem daarna op "geladen"; dan telt hij hier mee. Met een gekoppelde laadpaal komen de gemeten kWh en kosten er automatisch bij.</P>
      </View>
    );
  }
  return (
    <View>
      <SideBlock side={o.measured} title="Gemeten bij de laadpaal" tilde={false}
        note={o.estKwhSpread > 0.5 ? `Daarnaast ${kwh(o.estKwhSpread)} die de laadpaal zelf over de uren verdeelde; die tellen hier niet mee, want het is geen harde uurmeting.` : undefined} />
      <SideBlock side={o.estimated} title="Uit bevestigde plannen" tilde
        note={'Dit is wat het plan vooraf zei, niet wat er echt in ging; daarom staat er een ≈ voor. Je laadt zelden precies de geplande kWh.'} />

      <View style={styles.block}>
        <Text style={styles.blockT}>ERE</Text>
        <View style={styles.row}>
          <Stat value={`≈ ${Math.round(total)}`} label="ERE verdiend" />
          <Stat value={`≈ ${eur2(ereValue)}`} label="geschatte waarde" tone="good" />
        </View>
        <Pills label="Aanname: opbrengst per kWh" options={ERE_OPTIONS.map((v) => ({ v, l: v === 0 ? 'geen' : `${v} ct` }))}
          value={ereCt} onChange={(v) => set({ ereCtPerKwh: v })} />
        <Small>
          We rekenen met één ERE per geladen kWh en {ereCt === 0 ? 'geen opbrengst' : `${ereCt} ct per kWh`}. Dat is een aanname, geen afrekening: wat je echt krijgt hangt af van met wie je het regelt. Verkoop je je ERE al via een laadpas of laadpaalpartij, dan is hun uitkering het getal dat klopt.
        </Small>
      </View>
    </View>
  );
}


const styles = StyleSheet.create({
  block: { marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: C.line },
  blockT: { fontSize: 15, fontWeight: '700', color: C.ink },
  row: { flexDirection: 'row', flexWrap: 'wrap' },
});
