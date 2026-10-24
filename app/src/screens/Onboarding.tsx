import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView } from 'react-native';
import { Card, H1, P, Small, Pills } from '../components/ui';
import { SUPPLIERS, SUPPLIER_OPTIONS } from '../lib';
import { useSettings, QUARTER_SUPPLIERS, type Level } from '../settings';
import { C } from '../theme';
import { PlateLookup, applyPlate } from '../components/CarFields';
import TerugblikCard, { KM_OPTIONS, DEFAULT_KM, KM_LABEL } from '../components/Terugblik';
import { defaultChargeKw, PHEV_KWH } from '../planner';
import type { PlateInfo } from '../rdw';
import type { Forecast } from '../types';
import Verdict from '../components/Verdict';

const CARS: { l: string; kwh: number; kw: number }[] = [
  { l: 'Kleine EV (40 kWh)', kwh: 40, kw: 7.4 },
  { l: 'Gemiddelde EV (60 kWh)', kwh: 60, kw: 11 },
  { l: 'Grote EV (80 kWh)', kwh: 80, kw: 11 },
  { l: 'Plug-in hybride (15 kWh)', kwh: 15, kw: 3.7 },
];

export default function Onboarding({ data }: { data: Forecast | null }) {
  const { s, set, setProfile, transform } = useSettings();
  // Backlog 1: eerst waarde laten zien (stap -1), pas daarna leverancier en auto vragen.
  const [step, setStep] = useState(-1);
  const [supplier, setSupplier] = useState(s.profile.supplier);
  const [car, setCar] = useState<number | 'none' | 'plate'>(1);
  const [info, setInfo] = useState<PlateInfo | null>(null);
  // Backlog 50: "Snel, 11 kW" zegt mensen niets. We vragen waar je laadt; het vermogen volgt uit de auto.
  const [where, setWhere] = useState<'paal' | 'stopcontact'>('paal');
  const [kmYear, setKmYear] = useState(s.profile.kmPerYear ?? DEFAULT_KM);
  const [level, setLevel] = useState<Level>('plannen');

  // Accu van de nu gekozen auto, om te weten of het een plug-in hybride is (backlog 58).
  const batteryHere = car === 'none' ? 0
    : car === 'plate' ? (info?.batteryKwhEst ?? s.profile.batteryKwh)
      : CARS[car as number].kwh;
  const phevHere = car !== 'none' && batteryHere > 0 && batteryHere < PHEV_KWH;

  const carProfile = () => {
    const hasEV = car !== 'none';
    const c = hasEV && car !== 'plate' ? CARS[car as number] : null;
    const fromPlate = car === 'plate' && info ? applyPlate(info) : {};
    const battery = c ? c.kwh : car === 'plate' && info?.batteryKwhEst ? info.batteryKwhEst : s.profile.batteryKwh;
    const paalKw = c ? c.kw : defaultChargeKw(battery);
    return { supplier, quarterPlanning: QUARTER_SUPPLIERS.has(supplier), ...(c ? { batteryKwh: c.kwh } : {}), ...fromPlate, ...(hasEV ? { chargeKw: where === 'stopcontact' ? 2.3 : paalKw, kmPerYear: kmYear } : {}) };
  };
  const finish = () => {
    const hasEV = car !== 'none';
    setProfile(carProfile());
    set({ onboarded: true, hasEV, level: hasEV ? level : 'kijken', priceBasis: 'allin', routine: { ...s.routine, enabled: false } }); // Backlog 34: de routine gaat pas aan als je hem zelf instelt
  };
  // Na de autovraag het profiel alvast zetten, zodat de terugblik (57) op de laatste stap met jouw auto rekent.
  const next = () => { if (step === 1 && car !== 'none') setProfile(carProfile()); setStep(step + 1); };

  // Eerst rondkijken: met een gemiddeld tarief en zonder auto; alles is later aan te passen onder Meer.
  const skip = () => set({ onboarded: true, hasEV: false, level: 'kijken', priceBasis: 'allin', routine: { ...s.routine, enabled: false } });

  if (step === -1) {
    return (
      <ScrollView contentContainerStyle={styles.wrap}>
        <Text style={styles.brand}>⚡ WattNu</Text>
        <H1>Is stroom nu duur of goedkoop?</H1>
        {data ? <Verdict hours={data.hours} transform={transform} scope="today" days={data.days} /> : <P muted>De prijzen worden geladen…</P>}
        <P muted>Dit is de prijs bij een gemiddelde leverancier, inclusief belasting. Vertel in drie korte vragen wie je leverancier is en of je een elektrische auto hebt, dan wordt het jouw prijs en jouw advies.</P>
        <Pressable style={[styles.btn, { marginTop: 16 }]} onPress={() => setStep(0)}>
          <Text style={styles.btnT}>Maak het persoonlijk</Text>
        </Pressable>
        <Pressable style={[styles.btn, styles.btnGhost, { marginTop: 10 }]} onPress={skip} testID="onboarding-skip">
          <Text style={styles.btnGhostT}>Eerst rondkijken</Text>
        </Pressable>
        <Small>Je kunt dit later altijd invullen onder Meer.</Small>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.wrap}>
      <Text style={styles.brand}>⚡ WattNu</Text>
      <Text style={styles.step}>Vraag {step + 1} van 3</Text>

      {step === 0 && (
        <Card>
          <H1>Wie levert jouw stroom?</H1>
          <P muted>Dan laten we meteen jouw echte prijs zien, inclusief belasting en opslag.</P>
          <Pills options={[{ v: 'generic', l: 'Anders / weet ik niet' }, ...SUPPLIER_OPTIONS]} value={supplier} onChange={setSupplier} />
          <Small>Alle dynamische contracten volgen dezelfde beursprijs; het verschil zit in de opslag per kWh.</Small>
        </Card>
      )}

      {step === 1 && (
        <Card>
          <H1>Heb je een elektrische auto?</H1>
          <P muted>Vul je kenteken in, dan halen we accu en verbruik op bij de RDW. Of kies een grootte.</P>
          <PlateLookup onResult={(i) => { setInfo(i); setCar('plate'); }} onClear={() => { setInfo(null); if (car === 'plate') setCar(1); }} />
          {car === 'plate' && info && (
            <View style={styles.found}>
              <Text style={styles.foundT}>{info.make} {info.model}{info.year ? ` (${info.year})` : ''}</Text>
              <Text style={styles.foundX}>{info.batteryKwhEst ? `±${info.batteryKwhEst} kWh accu` : 'accu onbekend'} · {info.kwhPer100km ? `${String(info.kwhPer100km).replace('.', ',')} kWh/100 km` : 'verbruik onbekend'}{info.rangeKm ? ` · ${info.rangeKm} km` : ''}</Text>
            </View>
          )}
          <Text style={styles.or}>{car === 'plate' ? 'Of kies toch een grootte:' : 'Zonder kenteken:'}</Text>
          <Pills options={[...CARS.map((c, i) => ({ v: i as number | 'none' | 'plate', l: c.l })), { v: 'none' as const, l: 'Geen EV' }]} value={car} onChange={setCar} />
          {car !== 'none' && (
            <View>
              <Pills label="Waar laad je thuis?" options={[{ v: 'paal', l: 'Laadpaal' }, { v: 'stopcontact', l: 'Gewoon stopcontact' }]} value={where} onChange={(v) => setWhere(v as 'paal' | 'stopcontact')} />
              {/* Backlog 58: bij een kleine accu (plug-in hybride) vragen we de elektrische kilometers,
                  anders valt de terugblik te hoog uit: die neemt aan dat alle kilometers elektrisch zijn. */}
              <Pills label={KM_LABEL(phevHere)} options={KM_OPTIONS.map((v) => ({ v, l: `${v.toLocaleString('nl-NL')} km` }))} value={kmYear} onChange={setKmYear} />
              <Small>Een schatting is goed genoeg. Hiermee rekenen we uit wat slim laden je het afgelopen jaar had opgeleverd.{phevHere ? ' Rijd je een deel op benzine, reken dan alleen de elektrische kilometers mee.' : ''}</Small>
            </View>
          )}
        </Card>
      )}

      {step === 2 && (
        <Card>
          {car !== 'none' && <TerugblikCard compact />}
          <H1>Hoe wil je WattNu gebruiken?</H1>
          {/* Backlog 50: de drie niveaus in de woorden van de gebruiksgevallen (40), zonder AI-taal. */}
          <Option on={level === 'kijken'} onPress={() => setLevel('kijken')} title="Zelf regelen" text={car !== 'none' ? 'Ik kom thuis en wil zien of ik nu moet laden of beter even wacht. Ik beslis zelf.' : 'Ik wil zien wanneer stroom goedkoop is, en zet zelf de was of de vaatwasser aan.'} />
          {car !== 'none' && <Option on={level === 'plannen'} onPress={() => setLevel('plannen')} title="Met WattNu plannen" text="Ik moet de komende dagen laden. Ik zeg wanneer de auto klaar moet zijn; WattNu zoekt het goedkoopste moment." />}
          {car !== 'none' && <Option on={level === 'vanzelf'} onPress={() => setLevel('vanzelf')} title="Vanzelf" text="Ik laad op vaste dagen, bijvoorbeeld door de week om 7:00 klaar. WattNu plant elke keer voor me en geeft een seintje als het laden begint. Je zet de routine aan onder Meer › Routine." />}
          <Small>Je kunt dit altijd wijzigen onder Meer.</Small>
        </Card>
      )}

      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Pressable style={[styles.btn, styles.btnGhost]} onPress={() => setStep(step - 1)}><Text style={styles.btnGhostT}>Terug</Text></Pressable>
        <Pressable style={[styles.btn, { flex: 1 }]} onPress={() => (step < 2 ? next() : finish())} testID="onboarding-next">
          <Text style={styles.btnT}>{step < 2 ? 'Verder' : 'Klaar'}</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

function Option({ on, onPress, title, text }: { on: boolean; onPress: () => void; title: string; text: string }) {
  return (
    <Pressable onPress={onPress} style={[styles.opt, on && styles.optOn]}>
      <Text style={[styles.optT, on && { color: '#fff' }]}>{title}</Text>
      <Text style={[styles.optX, on && { color: '#E6EFE9' }]}>{text}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16, paddingTop: 40, maxWidth: 560, width: '100%', alignSelf: 'center' },
  brand: { fontSize: 22, fontWeight: '800', color: C.accent, marginBottom: 4 },
  step: { fontSize: 12, color: C.muted, marginBottom: 14 },
  btn: { backgroundColor: C.ink, borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
  btnT: { color: '#fff', fontWeight: '700', fontSize: 16 },
  btnGhost: { backgroundColor: C.card, borderWidth: 1, borderColor: C.line, paddingHorizontal: 18 },
  btnGhostT: { color: C.ink, fontWeight: '700', fontSize: 16 },
  opt: { borderWidth: 1, borderColor: C.line, borderRadius: 12, padding: 14, marginTop: 10, backgroundColor: C.card },
  optOn: { backgroundColor: C.accent, borderColor: C.accent },
  optT: { fontSize: 16, fontWeight: '700', color: C.ink },
  optX: { fontSize: 13, color: C.muted, marginTop: 3, lineHeight: 18 },
  found: { backgroundColor: C.accentSoft, borderRadius: 12, padding: 12, marginTop: 10 },
  foundT: { fontSize: 16, fontWeight: '700', color: C.ink },
  foundX: { fontSize: 13, color: C.muted, marginTop: 2 },
  or: { fontSize: 12, color: C.muted, marginTop: 14 },
});
