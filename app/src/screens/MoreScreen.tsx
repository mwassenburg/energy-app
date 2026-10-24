import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, Linking } from 'react-native';
import type { Forecast } from '../types';
import { Card, H1, H2, P, Small, Pills, Stat } from '../components/ui';
import { fmt, labelDay, labelFull, hourOf, SUPPLIERS, SUPPLIER_OPTIONS, SUPPLIERS_UPDATED } from '../lib';
import { useSettings, QUARTER_SUPPLIERS, DEFAULT_BLOCK_ALERT, DEFAULT_PLAN_ALERT, DEFAULT_ROUTINE, type BlockAlert, type PlanAlert, type Level, type ViewMode } from '../settings';
import { totalWp } from '../solar';
import PriceBuildup, { buildup } from '../components/PriceBuildup';
import OverviewPanel, { overviewSummary } from '../components/Overview';
import { CarFields, SolarFields } from '../components/CarFields';
import { pushSupported, isIosNotInstalled, enablePush, disablePush } from '../push';
import { Wheel } from '../components/Wheel';
import { C } from '../theme';

const records = require('../../assets/records.json');

const FAQ: { q: string; a: string }[] = [
  { q: 'Wanneer is stroom deze week het goedkoopst?', a: 'Het goedkoopste venster van komende week staat op het tabblad Week groen gemarkeerd. Kies 1 tot 24 uur: voor een EV-laadbeurt past 3 uur meestal precies, een wasmachine heeft aan 2 uur genoeg en een warmtepomp-opwarmcyclus zit beter bij 5 uur.' },
  { q: 'Wat is een dynamisch energiecontract?', a: 'Je betaalt elk uur een andere prijs: de beursprijs van dat uur. De prijzen voor morgen worden elke dag rond 13:00 bekend. Op zonnige weekendmiddagen kan de prijs naar nul of eronder, op windstille winteravonden richting 40 cent. Boven op de beursprijs komen energiebelasting, de opslag van je leverancier en btw.' },
  { q: 'Wat betaal ik echt per kWh?', a: 'Jouw prijs: de beursprijs plus de opslag van je leverancier (2 tot 3 cent), energiebelasting (€0,0916 per kWh in 2026) en daarover 21% btw. Kies onder Mijn instellingen je leverancier, dan rekent WattNu met jouw prijs. Een beursprijs van 5 cent wordt zo ongeveer 20 cent.' },
  { q: 'Hoe werkt de voorspelling?', a: 'WattNu heeft van ruim tien jaar stroomprijzen geleerd hoe wind, zon, temperatuur, feestdagen en het weekpatroon de prijs bepalen. Elke dag rekent het met de nieuwste weersverwachting voor Nederland, de Noordzee en Duitsland de prijzen voor de komende zeven dagen uit. Daarna corrigeert het zichzelf met de fouten van de afgelopen week.' },
  { q: 'Hoe nauwkeurig is dat?', a: 'We toetsen de voorspelling achteraf aan de echte prijzen, met alleen de informatie die er op dat moment was: hoeveel cent we er gemiddeld naast zaten, en of het goedkoopste blok van 3 uur op het juiste moment lag. Voor morgen zitten we gemiddeld ruim 2 cent naast de echte prijs en ligt het goedkoopste blok in 19 van de 20 dagen binnen een uur goed. Een week vooruit wordt dat ruim 3 cent. De cijfers staan hieronder bij Hoe goed is de voorspelling.' },
  { q: 'Waarom worden prijzen soms negatief?', a: 'Bij overschot: als wind, zon en basislast samen meer produceren dan het net kwijt kan, dalen prijzen door nul en betalen producenten om hun stroom kwijt te raken. Dat gebeurt vooral op zonnige weekendmiddagen en feestdagen in de buurlanden, en het komt elk jaar vaker voor.' },
  { q: 'Welke leveranciers hebben dynamische tarieven?', a: 'Onder andere Tibber, Frank Energie, Zonneplan, EnergyZero, ANWB Energie en NextEnergy. Ze volgen allemaal dezelfde beursprijs; het verschil zit in de opslag per kWh en de vaste maandbijdrage. Deze app is leverancier-onafhankelijk.' },
];

const ct1 = (v?: number) => v == null ? '–' : `${(v * 100).toFixed(1).replace('.', ',')} ct`;
const pct0 = (v?: number) => v == null ? '–' : `${Math.round(v * 100)}%`;

/**
 * Backlog 15: trefzekerheid in gewone taal. Bron: data.accuracy (backtest, uit model/out/metrics.json) en
 * data.accuracy.live (onze eigen cijfers van de laatste 30 dagen; sinds D18 zit de meting tegenover
 * WattWanneer niet meer in de openbare forecast). Oude forecast.json zonder accuracy valt terug op holdout_mae.
 */
function Trefzekerheid({ data, transform }: { data: Forecast; transform: (p: number) => number }) {
  const acc = data.accuracy;
  const live = acc?.live;
  if (!acc) {
    const mae = data.meta.holdout_mae;
    return (
      <View>
        <P muted>Hoeveel cent de voorspelling gemiddeld naast de echte prijs zat, per dag vooruit.</P>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {Object.entries(mae).map(([k, v]) => (<Stat key={k} value={ct1(v)} label={k === '1' ? 'voor morgen' : `${k} dagen vooruit`} />))}
        </View>
      </View>
    );
  }
  const h1 = acc.by_horizon['1'], h7 = acc.by_horizon['7'];
  const naive = acc.naive?.vorige_week;
  const [a, b] = acc.window.split('..');
  const maand = (iso: string) => ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'][parseInt(iso.slice(5, 7), 10) - 1];
  const keys = Object.keys(acc.by_horizon).sort((x, y) => +x - +y);
  // Backlog 55 (bij 15): "2 ct ernaast" zegt niets zonder referentie; zet hem af tegen de gemiddelde prijs die je betaalt.
  const known = data.hours.filter((h) => h.source === 'epex');
  const meanBeurs = known.length ? known.reduce((a, h) => a + h.price, 0) / known.length : null;
  const errPct = (mae?: number) => {
    if (mae == null || meanBeurs == null) return '';
    const shown = transform(meanBeurs), err = transform(meanBeurs + mae) - shown;
    return shown > 0.05 ? `, ongeveer ${Math.round((100 * err) / shown)}% van de gemiddelde prijs per kWh (${ct1(shown)})` : '';
  };
  return (
    <View>
      <P>
        Het goedkoopste blok van 3 uur van morgen ligt in <Text style={styles.sterk}>{pct0(h1?.bullseye_1h)}</Text> van de dagen binnen een uur goed.
        De prijs zelf zit gemiddeld <Text style={styles.sterk}>{ct1(h1?.mae)}</Text> naast de echte beursprijs{errPct(h1?.mae)}.
        Een week vooruit wordt dat {pct0(h7?.bullseye_1h)} en {ct1(h7?.mae)}. Wie toch in ons blok laadt terwijl een ander uur net goedkoper was, betaalt gemiddeld {h1?.window_cost == null ? '–' : `${(h1.window_cost * 100).toFixed(2).replace('.', ',')} ct`} per kWh te veel.
      </P>
      <View style={styles.trow}>
        <Text style={[styles.tcell, styles.thead, { flex: 1.6, textAlign: 'left' }]}>Dag vooruit</Text>
        <Text style={[styles.tcell, styles.thead]}>Ernaast</Text>
        <Text style={[styles.tcell, styles.thead]}>Blok ±1 uur</Text>
        <Text style={[styles.tcell, styles.thead]}>Blok exact</Text>
      </View>
      {keys.map((k) => {
        const r = acc.by_horizon[k];
        return (
          <View key={k} style={styles.trow}>
            <Text style={[styles.tcell, { flex: 1.6, textAlign: 'left' }]}>{k === '1' ? 'Morgen' : `+${k} dagen`}</Text>
            <Text style={[styles.tcell, styles.tbold]}>{ct1(r.mae)}</Text>
            <Text style={styles.tcell}>{pct0(r.bullseye_1h)}</Text>
            <Text style={styles.tcell}>{pct0(r.bullseye)}</Text>
          </View>
        );
      })}
      {naive && (
        <View style={styles.trow}>
          <Text style={[styles.tcell, { flex: 1.6, textAlign: 'left', color: C.muted }]}>Zonder model: "zelfde als vorige week"</Text>
          <Text style={[styles.tcell, { color: C.muted }]}>{ct1(naive.mae)}</Text>
          <Text style={[styles.tcell, { color: C.muted }]}>{pct0(naive.bullseye_1h)}</Text>
          <Text style={[styles.tcell, { color: C.muted }]}>{pct0(naive.bullseye)}</Text>
        </View>
      )}
      <Small>
        Gemeten over {acc.days} dagen, {maand(a)} tot en met {maand(b)} {b.slice(0, 4)}, achteraf en eerlijk: per dag alleen met de prijzen en weersverwachting die er toen waren. "Blok exact" is streng: in de vlakke middagdip schelen twee uren vaak minder dan een halve cent, dan is het exacte uur een muntworp. Daarom tellen we ook "binnen 1 uur".
        {live?.mae != null ? ` In de praktijk, afgelopen ${live.days ?? 30} dagen: ${ct1(live.mae)} ernaast voor morgen en ${pct0(live.bullseye_1h)} binnen een uur.` : ''}
      </Small>
    </View>
  );
}

export default function MoreScreen({ data, transform }: { data: Forecast; transform: (p: number) => number }) {
  const [tab, setTab] = useState<'hour' | 'day' | 'year'>('hour');
  const [open, setOpen] = useState<number | null>(null);
  const { s: instellingen, simple, ledger } = useSettings();
  const mae = data.meta.holdout_mae;
  const years = Object.entries(records.year as Record<string, number>);
  const neg = records.negative_hours_per_year as Record<string, number>;
  const maxY = Math.max(...years.map(([, v]) => v));
  // Samenvattingen voor de dichte uitklapblokken (backlog 61).
  const h1acc = data.accuracy?.by_horizon?.['1'];
  const accSum = h1acc?.mae != null ? `${ct1(h1acc.mae)} ernaast voor morgen, blok ${pct0(h1acc.bullseye_1h)} binnen een uur` : 'cijfers van de laatste backtest';
  const bu = buildup(data, instellingen.profile.supplier);
  const buSum = bu ? `Jouw prijs vandaag gemiddeld ${ct1(bu.total)} per kWh` : 'beursprijs, opslag, belasting en btw';

  return (
    <View>
      <H1>Meer</H1>
      <P muted>{simple ? 'Je instellingen, je overzicht, uitleg en bronnen.' : 'Je instellingen, je overzicht, records, hoe goed we voorspellen, uitleg en bronnen.'} Tik op een onderdeel om het open te klappen.</P>

      {/* Backlog 6: Meer in hoofdstukjes die je openklapt; aan/uit staat bovenaan in het blok. */}
      <View style={{ marginTop: 14 }}><SettingsPanel /></View>

      {/* Backlog 62: wat de app je tot nu toe heeft opgeleverd. */}
      <H2>Mijn overzicht</H2>
      <Fold title="Laadbeurten, kosten en ERE" summary={overviewSummary(ledger)} testID="fold-overzicht">
        <OverviewPanel />
      </Fold>

      {/* Backlog 30 en 55: records en trefzekerheid zijn voor de energienerd: alleen in de weergave Uitgebreid.
          Backlog 61: ook deze blokken klap je open, zodat Meer kort blijft. */}
      {!simple && <Fold title="Records" summary={`Beursprijs sinds ${records.since.slice(0, 4)}`} testID="fold-records">
        <Small>Beursprijs sinds {records.since.slice(0, 4)}, bijgewerkt {labelDay(records.updated + 'T12:00:00')}.</Small>
        <Pills options={[{ v: 'hour', l: 'Uur' }, { v: 'day', l: 'Dag' }, { v: 'year', l: 'Jaar' }]} value={tab} onChange={setTab} />
        {tab === 'hour' && (
          <View style={styles.grid}>
            <Rec title="Goedkoopste uur ooit" v={records.hour.cheapest_ever.price} when={`${labelFull(records.hour.cheapest_ever.time)}, ${hourOf(records.hour.cheapest_ever.time)}:00`} tone="good" />
            <Rec title="Duurste uur ooit" v={records.hour.priciest_ever.price} when={`${labelFull(records.hour.priciest_ever.time)}, ${hourOf(records.hour.priciest_ever.time)}:00`} tone="bad" />
            <Rec title="Goedkoopste uur dit jaar" v={records.hour.cheapest_year.price} when={`${labelFull(records.hour.cheapest_year.time)}, ${hourOf(records.hour.cheapest_year.time)}:00`} tone="good" />
            <Rec title="Duurste uur dit jaar" v={records.hour.priciest_year.price} when={`${labelFull(records.hour.priciest_year.time)}, ${hourOf(records.hour.priciest_year.time)}:00`} tone="bad" />
          </View>
        )}
        {tab === 'day' && (
          <View style={styles.grid}>
            <Rec title="Goedkoopste dag ooit" v={records.day.cheapest_ever.price} when={labelFull(records.day.cheapest_ever.date + 'T12:00:00')} tone="good" />
            <Rec title="Duurste dag ooit" v={records.day.priciest_ever.price} when={labelFull(records.day.priciest_ever.date + 'T12:00:00')} tone="bad" />
            <Rec title="Goedkoopste dag dit jaar" v={records.day.cheapest_year.price} when={labelFull(records.day.cheapest_year.date + 'T12:00:00')} tone="good" />
            <Rec title="Duurste dag dit jaar" v={records.day.priciest_year.price} when={labelFull(records.day.priciest_year.date + 'T12:00:00')} tone="bad" />
          </View>
        )}
        {tab === 'year' && (
          <View>
            {years.map(([y, v]) => (
              <View key={y} style={styles.yrow}>
                <Text style={styles.yl}>{y}</Text>
                <View style={styles.ybarWrap}><View style={[styles.ybar, { width: `${(v / maxY) * 100}%` }]} /></View>
                <Text style={styles.yv}>{fmt(v, 3)}</Text>
                <Text style={styles.yn}>{neg[y] ?? 0} u &lt; 0</Text>
              </View>
            ))}
            <Small>Gemiddelde beursprijs per jaar en het aantal uren met een negatieve prijs.</Small>
          </View>
        )}
      </Fold>}

      {!simple && <Fold title="Hoe goed is de voorspelling?" summary={accSum} testID="fold-trefzekerheid">
        <Trefzekerheid data={data} transform={transform} />
      </Fold>}

      <Fold title="Waaruit bestaat de prijs?" summary={buSum} testID="fold-opbouw">
        <PriceBuildup data={data} card={false} heading={false} />
      </Fold>

      <Card>
        <H2>Veelgestelde vragen</H2>
        {FAQ.map((f, i) => (
          <Pressable key={i} onPress={() => setOpen(open === i ? null : i)} style={styles.faq}>
            <Text style={styles.q}>{open === i ? '▾' : '▸'} {f.q}</Text>
            {open === i && <P>{f.a}</P>}
          </Pressable>
        ))}
      </Card>

      <Card>
        <H2>Bronnen</H2>
        <Bron naam="Stroomprijzen" tekst="Day-ahead-beursprijs voor Nederland, gepubliceerd door Bundesnetzagentur | SMARD.de onder CC BY 4.0, opgehaald via Energy-Charts (Fraunhofer ISE)." links={[['smard.de', 'https://www.smard.de/en/datennutzung'], ['energy-charts.info', 'https://www.energy-charts.info/']]} />
        <Bron naam="Terugval voor prijzen" tekst="Als Energy-Charts niet bereikbaar is: ENTSO-E Transparency Platform (bron van publicatie) en EnergyZero." links={[['transparency.entsoe.eu', 'https://transparency.entsoe.eu/']]} />
        <Bron naam="Weer en zon" tekst="Weersverwachting voor het model en de zonverwachting van je panelen: Open-Meteo (CC BY 4.0)." links={[['open-meteo.com', 'https://open-meteo.com/']]} />
        <Bron naam="Auto op kenteken" tekst="Open data van de RDW (CC0)." links={[['opendata.rdw.nl', 'https://opendata.rdw.nl/']]} />
        <Bron naam="Leveranciersopslagen" tekst={`Tarieven van de leveranciers zelf, verzameld via overstappen.nl; bijgewerkt ${SUPPLIERS_UPDATED}. Controleer altijd je eigen contract.`} links={[['overstappen.nl', 'https://www.overstappen.nl/energie/leveranciers/dynamisch/']]} />
        <Small>Laatste run {labelDay(data.meta.generated_at)} {data.meta.generated_at.slice(11, 16)}, prijsbron: {bronLabel(data)}. WattNu is onafhankelijk en wordt niet gesponsord door een leverancier.</Small>
      </Card>

      <Small>Prijzen zijn de Nederlandse beursprijs voor stroom per uur. "Jouw prijs" telt energiebelasting, leveranciersopslag en btw erbij; vaste maandkosten niet. Aan de voorspelling kunnen geen rechten worden ontleend.</Small>
      <View style={{ height: 30 }} />
    </View>
  );
}

const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
/** Backlog 59: elke tijd van de dag als "klaar om" voor de routine. */
const HOURS = Array.from({ length: 24 }, (_, h) => ({ v: h, l: `${String(h).padStart(2, '0')}:00` }));
/** Backlog 6: één uitklapblok. Dicht toont het alleen de titel en een korte samenvatting van wat er nu staat. */
function Fold({ title, summary, children, testID }: { title: string; summary: string; children: React.ReactNode; testID?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Card style={styles.fold}>
      <Pressable onPress={() => setOpen(!open)} style={styles.foldHead} accessibilityRole="button" accessibilityState={{ expanded: open }} testID={testID}>
        <View style={{ flex: 1 }}>
          <Text style={styles.foldTitle}>{title}</Text>
          {!open && <Text style={styles.foldSum} numberOfLines={1}>{summary}</Text>}
        </View>
        <Text style={styles.plus}>{open ? '−' : '+'}</Text>
      </Pressable>
      {open && <View style={{ marginTop: 6 }}>{children}</View>}
    </Card>
  );
}

const LEVEL_LABEL: Record<Level, string> = { kijken: 'Zelf regelen', plannen: 'Met WattNu plannen', vanzelf: 'Vanzelf' };
function SettingsPanel() {
  const { s, set, setProfile } = useSettings();
  const p = s.profile;
  const r = s.routine;
  const supplierName = p.supplier === 'generic' ? 'Gemiddeld tarief (anders)' : SUPPLIERS[p.supplier]?.name ?? p.supplier;
  const carSum = !s.hasEV ? 'Geen elektrische auto' : p.make ? `${p.make} ${p.model ?? ''}`.trim() : `${String(p.batteryKwh).replace('.', ',')} kWh accu`;
  const panels = p.solarMode === 'planes' ? (p.solarPlanes ?? []).reduce((a, x) => a + x.panels, 0) : Object.values(p.solarPanels ?? {}).reduce((a, x) => a + (x || 0), 0);
  const solarSum = !p.hasSolar ? 'Uit' : totalWp(p) > 0 ? (p.solarMode === 'wp' ? `Aan · ${(totalWp(p) / 1000).toFixed(1).replace('.', ',')} kWp` : `Aan · ${panels} panelen`) : 'Aan · nog invullen';
  const routineSum = r.enabled ? `Aan · ${DAYS.filter((_, i) => r.days[i]).join(', ')} om ${r.hour}:00` : 'Uit';
  return (
    <View>
      <H2>Mijn instellingen</H2>
      <Fold title="Weergave en gebruik" summary={`${s.view === 'uitgebreid' ? 'Uitgebreid' : 'Eenvoudig'} · ${LEVEL_LABEL[s.level]}`} testID="fold-weergave">
        <Pills label="Weergave" options={[{ v: 'eenvoudig', l: 'Eenvoudig' }, { v: 'uitgebreid', l: 'Uitgebreid' }]} value={s.view} onChange={(v) => set({ view: v as ViewMode })} />
        <Small>Eenvoudig: grote cijfers en alleen het belangrijkste. Uitgebreid: ook de duurste uren, kwartierprijzen, records en meer details.</Small>
        <Pills label="Gebruik" options={[{ v: 'kijken', l: 'Zelf regelen' }, { v: 'plannen', l: 'Met WattNu plannen' }, { v: 'vanzelf', l: 'Vanzelf' }]} value={s.level} onChange={(v) => set({ level: v as Level, hasEV: v !== 'kijken' ? true : s.hasEV, routine: { ...r, enabled: v === 'vanzelf' ? r.enabled : false } })} />
        <Pills label="Prijsweergave" options={[{ v: 'allin', l: 'Jouw prijs' }, { v: 'kaal', l: 'Beursprijs (geavanceerd)' }]} value={s.priceBasis} onChange={(v) => set({ priceBasis: v as 'allin' | 'kaal' })} />
        <Pressable onPress={() => set({ onboarded: false })} style={{ marginTop: 8 }}><Text style={styles.link}>Onboarding opnieuw doorlopen ›</Text></Pressable>
      </Fold>

      <Fold title="Mijn leverancier" summary={supplierName} testID="fold-leverancier">
        <Pills label="Leverancier" options={[{ v: 'generic', l: 'Anders' }, ...SUPPLIER_OPTIONS]} value={p.supplier} onChange={(v) => setProfile({ supplier: v, quarterPlanning: QUARTER_SUPPLIERS.has(v) })} />
        <Small>Opslag {((SUPPLIERS[p.supplier]?.markup ?? 0) * 100).toFixed(2).replace('.', ',')} ct/kWh zonder btw{SUPPLIERS[p.supplier]?.fixed ? `, vast € ${SUPPLIERS[p.supplier].fixed!.toFixed(2).replace('.', ',')} per maand` : ''} (bron overstappen.nl, bijgewerkt {SUPPLIERS_UPDATED}; check je contract).</Small>
      </Fold>

      <Fold title="Mijn auto" summary={carSum} testID="fold-auto">
        <Pills label="Elektrische auto" options={[{ v: 'yes', l: 'Ja' }, { v: 'no', l: 'Nee' }]} value={s.hasEV ? 'yes' : 'no'} onChange={(v) => set({ hasEV: v === 'yes' })} />
        {s.hasEV && (
          <View>
            <CarFields p={p} setProfile={setProfile} />
            <Pills label="Kwartierplanning" options={[{ v: 'no', l: 'Uit' }, { v: 'yes', l: 'Aan' }]} value={p.quarterPlanning ? 'yes' : 'no'} onChange={(v) => setProfile({ quarterPlanning: v === 'yes' })} />
            <Small>Staat automatisch aan bij Tibber en ANWB (kwartierfacturering). Geldt voor vandaag en morgen; latere dagen per uur.</Small>
          </View>
        )}
      </Fold>

      <Fold title="Zonnepanelen" summary={solarSum} testID="fold-zon">
        <Pills label="Zonnepanelen" options={[{ v: 'yes', l: 'Aan' }, { v: 'no', l: 'Uit' }]} value={p.hasSolar ? 'yes' : 'no'} onChange={(v) => setProfile({ hasSolar: v === 'yes' })} />
        {p.hasSolar ? <SolarFields p={p} setProfile={setProfile} /> : <Small>Zet dit aan als je zonnepanelen hebt; dan zie je hun verwachte opbrengst in de grafiek.</Small>}
      </Fold>

      <Fold title="Meldingen" summary={s.push ? 'Aan' : 'Uit'} testID="fold-meldingen">
        <PushToggle />
      </Fold>

      {s.hasEV && (
        <Fold title="Routine" summary={routineSum} testID="fold-routine">
          {/* Backlog 34 en 6: eerst aan/uit, dan pas dagen en tijd. Aanzetten = gebruik Vanzelf. */}
          <Pills label="Routine" options={[{ v: 'yes', l: 'Aan' }, { v: 'no', l: 'Uit' }]} value={r.enabled ? 'yes' : 'no'}
            onChange={(v) => v === 'yes' ? set({ level: 'vanzelf', routineChecked: true, routine: { ...DEFAULT_ROUTINE, ...r, enabled: true } }) : set({ routine: { ...r, enabled: false }, routineChecked: true })} />
          {r.enabled ? (
            <View>
              <Text style={styles.subH}>Op welke dagen?</Text>
              <View style={styles.dayRow}>
                {DAYS.map((d, i) => (
                  <Pressable key={d} onPress={() => set({ routine: { ...r, days: r.days.map((x, j) => (j === i ? !x : x)) } })} style={[styles.day, r.days[i] && styles.dayOn]}>
                    <Text style={[styles.dayT, r.days[i] && { color: '#fff' }]}>{d}</Text>
                  </Pressable>
                ))}
              </View>
              {/* Backlog 59: sommige mensen hebben avond- of middagdiensten. Daarom hetzelfde
                  draaiwiel als bij het laadplan (9), met elke tijd van de dag, plus de gangbare
                  ochtendtijden als snelkeuze. Eén tijd voor alle gekozen dagen (per dag is 60). */}
              <Text style={styles.subH}>Klaar om</Text>
              <Pills options={[5, 6, 7, 8, 9, 17].map((h) => ({ v: h, l: `${h}:00` }))} value={r.hour} onChange={(v) => set({ routine: { ...r, hour: v } })} />
              <View style={styles.hourWheel}>
                <Wheel options={HOURS} value={r.hour} onChange={(v) => set({ routine: { ...r, hour: v } })} testID="wheel-routine-hour" />
              </View>
              <Small>Draai aan het wiel voor een andere tijd. Nu: klaar om {String(r.hour).padStart(2, '0')}:00.</Small>
              <Pills label="Laden tot" options={[{ v: 'full', l: 'Vol' }, { v: 'target', l: `${r.socTarget}%` }]} value={r.mode} onChange={(v) => set({ routine: { ...r, mode: v as 'full' | 'target' } })} />
              <Pills label="Accu bij thuiskomst (aanname)" options={[20, 30, 40, 50, 60].map((v) => ({ v, l: `${v}%` }))} value={r.socAssumed} onChange={(v) => set({ routine: { ...r, socAssumed: v } })} />
              <Small>WattNu plant elke dag het volgende routine-moment. Op Laadplan kun je de accustand van dat moment corrigeren.{s.push ? ' Je krijgt een seintje als het laden begint.' : ' Zet Meldingen aan voor een seintje als het laden begint.'}</Small>
            </View>
          ) : (
            <Small>Laad je vaste dagen, bijvoorbeeld door de week om 7:00 klaar? Zet de routine aan, dan plant WattNu elke dag voor je en krijg je een seintje.</Small>
          )}
        </Fold>
      )}
      <Small>Instellingen worden alleen op dit apparaat bewaard.</Small>
    </View>
  );
}

function PushToggle() {
  const { s, set, ledger } = useSettings();
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = pushSupported();
  const toggle = async (v: string) => {
    setBusy(true); setMsg(null);
    try {
      if (v === 'yes') { await enablePush(s, ledger); set({ push: true }); setMsg('Aan. Elke dag rond 13:15, na de publicatie van de prijzen van morgen, krijg je één melding.'); }
      else { await disablePush(); set({ push: false }); }
    } catch (e: any) { setMsg(e?.message ?? 'Mislukt.'); }
    finally { setBusy(false); }
  };
  return (
    <View>
      <Pills label="Meldingen" options={[{ v: 'yes', l: busy ? 'Even…' : 'Aan' }, { v: 'no', l: 'Uit' }]} value={s.push ? 'yes' : 'no'} onChange={toggle} />
      {!supported && <Small>Meldingen werken in deze browser niet. {isIosNotInstalled() ? 'Op iPhone: zet WattNu eerst op je beginscherm (Delen › Zet op beginscherm) en open hem van daaruit.' : 'Gebruik Chrome of Edge, of installeer de app op je beginscherm.'}</Small>}
      {supported && !msg && <Small>{s.hasEV && s.routine.enabled ? 'Eén melding per dag met je laadplan voor de routine en de tijd voor je autotimer.' : 'Eén melding per dag met het goedkoopste en duurste venster van morgen, in jouw prijs.'}</Small>}
      {msg && <Small>{msg}</Small>}
      {s.push && (
        <View>
          {s.hasEV && <PlanAlertSettings />}
          <Pills label="Waarschuwing bij negatieve of hoge prijzen" options={[{ v: 'yes', l: 'Aan' }, { v: 'no', l: 'Uit' }]} value={s.alerts === false ? 'no' : 'yes'} onChange={(v) => set({ alerts: v === 'yes' })} />
          <Small>Zakt de stroomprijs morgen onder nul of wordt hij erg duur, dan staat dat bovenaan in je dagelijkse melding.</Small>
          <BlockAlertSettings />
          <Pills label="Weekbericht op zondagavond" options={[{ v: 'yes', l: 'Aan' }, { v: 'no', l: 'Uit' }]} value={s.weekly ? 'yes' : 'no'} onChange={(v) => set({ weekly: v === 'yes' })} />
          <Small>Zondag rond 19:00 één bericht in gewone taal: welke dagen goedkoop zijn, wanneer het duur wordt en het beste moment om te laden.</Small>
        </View>
      )}
    </View>
  );
}

/** Backlog 52: seintje kort voordat je laadplan begint; bij laden in de nacht om 22:00. */
function PlanAlertSettings() {
  const { s, set } = useSettings();
  const pa: PlanAlert = { ...DEFAULT_PLAN_ALERT, ...(s.planAlert ?? {}) };
  const upd = (patch: Partial<PlanAlert>) => set({ planAlert: { ...pa, ...patch } });
  return (
    <View>
      <Pills label="Seintje als je laadplan begint" options={[{ v: 'yes', l: 'Aan' }, { v: 'no', l: 'Uit' }]} value={pa.enabled ? 'yes' : 'no'} onChange={(v) => upd({ enabled: v === 'yes' })} />
      {pa.enabled && (
        <View>
          <Pills label="Hoe lang van tevoren?" options={[15, 30, 60].map((m) => ({ v: m, l: m === 60 ? '1 uur' : `${m} min` }))} value={pa.leadMin} onChange={(m) => upd({ leadMin: m as PlanAlert['leadMin'] })} />
          <Small>Begint het laden 's nachts (tussen 23:00 en 07:00), dan krijg je om 22:00 een seintje om de auto vanavond aan te sluiten. Geldt voor plannen die je gebruikt en voor je routine.</Small>
        </View>
      )}
    </View>
  );
}

/** Backlog 44: melding kort voordat het goedkoopste blok van de dag begint. */
function BlockAlertSettings() {
  const { s, set } = useSettings();
  const b = { ...DEFAULT_BLOCK_ALERT, ...(s.blockAlert ?? {}) };
  const upd = (patch: Partial<BlockAlert>) => set({ blockAlert: { ...b, ...patch } });
  const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
  return (
    <View>
      <Pills label="Seintje als het goedkoopste blok begint" options={[{ v: 'yes', l: 'Aan' }, { v: 'no', l: 'Uit' }]} value={b.enabled ? 'yes' : 'no'} onChange={(v) => upd({ enabled: v === 'yes' })} />
      {b.enabled ? (
        <View>
          <Small>Een half uur voordat het goedkoopste blok van vandaag begint: tijd om de was, de vaatwasser of de auto aan te zetten. Eén seintje per dag.</Small>
          <Pills label="Hoe lang moet het blok zijn?" options={[1, 2, 3].map((n) => ({ v: n, l: `${n} uur` }))} value={b.hours} onChange={(n) => upd({ hours: n })} />
          <Text style={styles.subH}>Op welke dagen?</Text>
          <View style={styles.dayRow}>
            {DAYS.map((d, i) => (
              <Pressable key={d} onPress={() => { const days = [...b.days]; days[i] = !days[i]; upd({ days }); }} style={[styles.day, b.days[i] && styles.dayOn]} accessibilityRole="checkbox" accessibilityState={{ checked: b.days[i] }}>
                <Text style={[styles.dayT, b.days[i] && { color: '#fff' }]}>{d}</Text>
              </Pressable>
            ))}
          </View>
          <Pills label="Ook 's nachts (23:00 tot 07:00)?" options={[{ v: 'yes', l: 'Ja' }, { v: 'no', l: 'Nee' }]} value={b.night ? 'yes' : 'no'} onChange={(v) => upd({ night: v === 'yes' })} />
        </View>
      ) : (
        <Small>Een half uur voordat het goedkoopste blok van de dag begint, zonder de app te openen.</Small>
      )}
    </View>
  );
}

/** Welke prijsbron de laatste dagelijkse run gebruikte (backlog D6). Oudere forecast.json heeft het veld nog niet. */
export function bronLabel(data: Forecast): string {
  const src = data.health?.price_source ?? data.meta.price_source;
  if (src === 'energy-charts') return 'Energy-Charts (SMARD, CC BY 4.0)';
  if (src === 'entsoe') return 'ENTSO-E (terugval)';
  return src ? String(src) : 'Energy-Charts';
}

function Bron({ naam, tekst, links }: { naam: string; tekst: string; links: [string, string][] }) {
  return (
    <View style={styles.bron}>
      <Text style={styles.bronNaam}>{naam}</Text>
      <Text style={styles.bronTekst}>{tekst}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        {links.map(([l, url]) => (
          <Pressable key={url} onPress={() => Linking.openURL(url)} accessibilityRole="link"><Text style={styles.link}>{l} ›</Text></Pressable>
        ))}
      </View>
    </View>
  );
}

function Rec({ title, v, when, tone }: { title: string; v: number; when: string; tone: 'good' | 'bad' }) {
  return (
    <View style={styles.rec}>
      <Text style={styles.recT}>{title}</Text>
      <Text style={[styles.recV, { color: tone === 'good' ? C.accent : C.warn }]}>{fmt(v)}<Text style={styles.recU}> per kWh</Text></Text>
      <Text style={styles.recW}>{when}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fold: { paddingVertical: 12, marginBottom: 10 },
  foldHead: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 },
  foldTitle: { fontSize: 17, fontWeight: '700', color: C.ink },
  foldSum: { fontSize: 14, color: C.muted, marginTop: 2 },
  plus: { fontSize: 26, lineHeight: 28, fontWeight: '600', color: C.accent, width: 28, textAlign: 'center' },
  subH: { fontSize: 14, fontWeight: '700', color: C.ink, marginTop: 12 },
  dayRow: { flexDirection: 'row', gap: 6, marginVertical: 6 },
  hourWheel: { flexDirection: 'row', marginTop: 4, marginBottom: 2 },
  day: { flex: 1, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: C.line, alignItems: 'center', backgroundColor: C.card },
  dayOn: { backgroundColor: C.accent, borderColor: C.accent },
  dayT: { fontSize: 12, fontWeight: '700', color: C.ink },
  link: { color: C.accent, fontWeight: '700' },
  trow: { flexDirection: 'row', paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: C.line },
  tcell: { flex: 1, fontSize: 13, color: C.ink, textAlign: 'right' },
  thead: { color: C.muted, fontSize: 11, textTransform: 'uppercase' },
  tbold: { fontWeight: '700', color: C.accent },
  sterk: { fontWeight: '700', color: C.ink },
  verdict: { marginTop: 10, fontSize: 15, fontWeight: '700', color: C.ink },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  rec: { flexBasis: '47%', flexGrow: 1, backgroundColor: C.bg, borderRadius: 10, padding: 12 },
  recT: { fontSize: 12, color: C.muted },
  recV: { fontSize: 22, fontWeight: '700', marginVertical: 2 },
  recU: { fontSize: 13, fontWeight: '600' },
  recW: { fontSize: 12, color: C.ink },
  yrow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  yl: { width: 40, color: C.ink, fontWeight: '600' },
  ybarWrap: { flex: 1, height: 8, backgroundColor: '#EEF1EC', borderRadius: 4 },
  ybar: { height: 8, backgroundColor: C.accent, borderRadius: 4 },
  yv: { width: 60, textAlign: 'right', color: C.ink, fontSize: 13 },
  yn: { width: 64, textAlign: 'right', color: C.muted, fontSize: 12 },
  faq: { paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.line },
  bron: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.line },
  bronNaam: { fontSize: 14, fontWeight: '700', color: C.ink },
  bronTekst: { fontSize: 14, color: C.ink, marginVertical: 2, lineHeight: 20 },
  q: { fontSize: 15, fontWeight: '600', color: C.ink, marginBottom: 4 },
});
