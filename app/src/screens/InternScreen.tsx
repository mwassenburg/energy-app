import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TextInput, Pressable, Platform } from 'react-native';
import type { Forecast, Score, TrackSide } from '../types';
import { Pills } from '../components/ui';
import { Card, H1, H2, P, Small } from '../components/ui';
import { labelDay } from '../lib';
import { load, save } from '../store';
import { C } from '../theme';
import ChargerScreen from './ChargerScreen';
import { useSettings } from '../settings';

/**
 * Interne pagina (backlog D3): WattNu tegenover WattWanneer, alleen voor Mattijs en Joris.
 * Bereikbaar op /intern, nergens gelinkt in de app, niet geïndexeerd en achter een eenvoudige toegangscode.
 * Let op: de code is een drempel, geen beveiliging. De cijfers staan ook in de openbare forecast.json.
 */
const CODE_SHA256 = 'ffdc9a7956718ea53ab72283f7bf07e3a50efadeb24159ff3af104084e362384';

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const PERIODS: { v: string; l: string }[] = [{ v: '7', l: '7 dagen' }, { v: '30', l: '30 dagen' }, { v: '30_schoon', l: '30 dagen, zonder gaten' }];

/** Tabbladen op /intern. "Laadpaal" hangt aan de Zaptec-koppeling (api/zaptec.ts). */
const TABS: { v: string; l: string }[] = [{ v: 'meting', l: 'Meting' }, { v: 'laadpaal', l: 'Laadpaal' }];

/** Kies de meetperiode; oude track.json zonder periods valt terug op de 7-daagse velden. */
function sides(data: Forecast, period: string): { ours: TrackSide; ww: TrackSide } | null {
  const t = data.track;
  if (!t) return null;
  const p = t.periods?.[period];
  if (p) return p;
  return { ours: t.ours, ww: t.wattwanneer_scored_by_us };
}

export default function InternScreen({ data }: { data: Forecast }) {
  // De code zelf blijft bewaard: de laadpaal-koppeling stuurt hem mee naar api/zaptec.
  const bewaard = load<{ ok: boolean; code?: string }>('wattnu.intern', { ok: false });
  const [ok, setOk] = useState(() => bewaard.ok && !!bewaard.code);
  const [codeOk, setCodeOk] = useState(() => bewaard.code ?? '');
  const [tab, setTab] = useState<string>(() => load<{ t: string }>('wattnu.intern.tab', { t: 'meting' }).t);
  const kiesTab = (t: string) => { setTab(t); save('wattnu.intern.tab', { t }); };
  const { s: instellingen } = useSettings();
  const [period, setPeriod] = useState<string>(() => load<{ p: string }>('wattnu.intern.period', { p: '30_schoon' }).p);
  const kies = (p: string) => { setPeriod(p); save('wattnu.intern.period', { p }); };
  const [code, setCode] = useState('');
  const [fout, setFout] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const m = document.createElement('meta');
    m.name = 'robots'; m.content = 'noindex, nofollow';
    document.head.appendChild(m);
    document.title = 'WattNu intern';
    return () => { m.remove(); };
  }, []);

  const probeer = async () => {
    const schoon = code.trim().toLowerCase();
    const goed = (await sha256(schoon)) === CODE_SHA256;
    setFout(!goed);
    if (goed) { save('wattnu.intern', { ok: true, code: schoon }); setCodeOk(schoon); setOk(true); }
  };

  if (!ok) {
    return (
      <View>
        <H1>WattNu intern</H1>
        <Card>
          <P>Toegangscode</P>
          <TextInput value={code} onChangeText={setCode} onSubmitEditing={probeer} secureTextEntry autoCapitalize="none" style={styles.input} accessibilityLabel="Toegangscode" />
          <Pressable onPress={probeer} style={styles.btn}><Text style={styles.btnT}>Openen</Text></Pressable>
          {fout && <Small>Die code klopt niet.</Small>}
        </Card>
      </View>
    );
  }

  if (tab === 'laadpaal') {
    return (
      <View>
        <View style={{ marginBottom: 10 }}><Pills options={TABS} value={tab} onChange={kiesTab} /></View>
        <ChargerScreen code={codeOk} supplier={instellingen.profile.supplier} />
      </View>
    );
  }

  return (
    <View>
      <View style={{ marginBottom: 10 }}><Pills options={TABS} value={tab} onChange={kiesTab} /></View>
      <H1>WattNu tegenover WattWanneer</H1>
      <P muted>Alleen voor intern gebruik. Gemeten tegen de echte EPEX-prijzen, beide met dezelfde meetlat.</P>
      <Card style={{ marginTop: 14 }}>
        <H2>Bronbewaking</H2>
        <BronStatus data={data} />
      </Card>
      {!!data.track?.periods && (
        <View style={{ marginBottom: 6 }}>
          <Pills options={PERIODS} value={period} onChange={kies} />
          <Small>7 dagen is ruis voor bullseye (n=7). "Zonder gaten" laat de runs weg waarin de prijsreeks een dag miste (D9), bij beide kanten dezelfde uren.</Small>
        </View>
      )}
      <Card>
        <H2>Samenvatting</H2>
        <TrackTable data={data} period={period} />
      </Card>
      <Card>
        <H2>Per dag vooruit</H2>
        <HorizonTable data={data} period={period} />
      </Card>
      {data.health && (
        <Card>
          <H2>Gezondheid van de dagelijkse run</H2>
          {Object.entries(data.health.checks).map(([k, v]) => (
            <View key={k} style={styles.trow}>
              <Text style={[styles.tcell, { flex: 2, textAlign: 'left' }]}>{v.ok ? '✓' : '✗'} {k}</Text>
              <Text style={[styles.tcell, { flex: 3 }]}>{v.info ?? v.error ?? ''}</Text>
            </View>
          ))}
          <Small>Run van {labelDay(data.meta.generated_at)} {data.meta.generated_at.slice(11, 16)}{data.health.duration_s ? `, ${Math.round(data.health.duration_s / 60)} min` : ''}.</Small>
        </Card>
      )}
    </View>
  );
}

/** Backlog D6: welke prijsbron de laatste run gebruikte en of de prijzen van morgen binnen zijn. */
function BronStatus({ data }: { data: Forecast }) {
  const h = data.health;
  const src = h?.price_source ?? data.meta.price_source ?? null;
  const lic = h?.price_license ?? data.meta.price_license ?? null;
  const check = h?.checks?.price_source;
  const tomorrow = h?.tomorrow_published;
  const now = new Date();
  const nlHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Amsterdam', hour: '2-digit', hour12: false }).format(now));
  const laat = tomorrow === false && nlHour >= 14;
  const rows: [string, string, boolean | null][] = [
    ['Prijsbron laatste run', src === 'energy-charts' ? 'Energy-Charts (hoofdbron)' : src === 'entsoe' ? 'ENTSO-E (terugval)' : src ? String(src) : 'onbekend (oude run, zonder bronveld)', src == null ? null : src === 'energy-charts'],
    ['Licentie volgens de bron', lic ?? 'niet gemeld', lic ? lic.includes('CC BY') : null],
    ['Prijzen van morgen', tomorrow == null ? 'onbekend' : tomorrow ? `binnen (ankerdag ${h?.anchor_day ?? data.meta.anchor_day})` : laat ? 'NOG NIET BINNEN, na 14:00' : 'nog niet, verwacht rond 13:00', tomorrow == null ? null : tomorrow ? true : !laat],
  ];
  return (
    <View>
      {rows.map(([l, v, ok]) => (
        <View key={l} style={styles.trow}>
          <Text style={[styles.tcell, { flex: 2, textAlign: 'left' }]}>{ok == null ? '·' : ok ? '✓' : '✗'} {l}</Text>
          <Text style={[styles.tcell, { flex: 3 }, ok === false && { color: C.warn, fontWeight: '700' }]}>{v}</Text>
        </View>
      ))}
      {check?.info && <Small>{check.info}</Small>}
      <Small>Ontbreken de prijzen van morgen bij de herkansing van 14:10 nog, dan stuurt api/cron/refresh een melding naar het ntfy-topic (ALERT_NTFY_TOPIC op Vercel).</Small>
    </View>
  );
}

function pct(v?: number) { return v == null ? '–' : `${Math.round(v * 100)}%`; }
function ct(v?: number) { return v == null ? '–' : `${(v * 100).toFixed(1).replace('.', ',')} ct`; }
function hrs(v?: number) { return v == null ? '–' : `${v.toFixed(1).replace('.', ',')} u`; }
const ROWS: { l: string; f: (x?: Score | null) => string }[] = [
  { l: 'Gem. fout (MAE)', f: (x) => ct(x?.mae) },
  { l: 'Binnen 5 cent', f: (x) => pct(x?.within5) },
  { l: 'Richting correct', f: (x) => pct(x?.direction) },
  { l: 'Bullseye 3u-venster', f: (x) => pct(x?.bullseye) },
  { l: 'Bullseye binnen 1 uur', f: (x) => pct(x?.bullseye_1h) },
  { l: 'Kosten van de misser', f: (x) => x?.window_cost == null ? '–' : `${(x.window_cost * 100).toFixed(2).replace('.', ',')} ct/kWh` },
  { l: 'Naast optimaal', f: (x) => hrs(x?.window_dh) },
];

function TrackTable({ data, period }: { data: Forecast; period: string }) {
  const t = data.track;
  const sd = sides(data, period);
  if (!t || !sd) return <P muted>Nog geen live meting.</P>;
  const o = sd.ours.headline, w = period === '7' ? t.wattwanneer_self_reported : null, s = sd.ww.headline;
  // Oordeel op de gekozen periode (zelfde regel als track.verdict: 3 van 4 metrieken gewonnen).
  const verdict = (() => {
    if (!o || !s || (o.n_hours ?? 0) < 120) return period === '7' ? (t.verdict_apples_to_apples ?? t.verdict_vs_self_reported) : null;
    const wins = [(o.mae ?? 9) <= (s.mae ?? 9), (o.within5 ?? 0) >= (s.within5 ?? 0), (o.direction ?? 0) >= (s.direction ?? 0), (o.bullseye ?? 0) >= (s.bullseye ?? 0)].filter(Boolean).length;
    return wins >= 3 ? 'beter_of_gelijk' : wins === 2 ? 'gelijkwaardig' : 'slechter';
  })();
  const label = verdict === 'beter_of_gelijk' ? 'WattNu is beter of gelijk' : verdict === 'gelijkwaardig' ? 'Gelijkwaardig' : verdict === 'slechter' ? 'WattWanneer is beter' : `Meting vult zich: ${t.ours.n_hours}/120 uur`;
  return (
    <View>
      <P muted>Kolom "WW (ons)" is hun voorspelling, door ons gescoord met dezelfde meetlat.</P>
      <View style={styles.trow}><Text style={[styles.tcell, styles.thead, { flex: 2 }]}></Text><Text style={[styles.tcell, styles.thead]}>WattNu</Text><Text style={[styles.tcell, styles.thead]}>WW (zelf)</Text><Text style={[styles.tcell, styles.thead]}>WW (ons)</Text></View>
      {ROWS.map((r) => (
        <View key={r.l} style={styles.trow}>
          <Text style={[styles.tcell, { flex: 2, textAlign: 'left' }]}>{r.l}</Text>
          <Text style={[styles.tcell, styles.tbold]}>{r.f(o)}</Text>
          <Text style={styles.tcell}>{r.f(w)}</Text>
          <Text style={styles.tcell}>{r.f(s)}</Text>
        </View>
      ))}
      <Text style={[styles.verdict, verdict === 'slechter' && { color: C.warn }]}>{label}</Text>
      {t.prices_complete === false && <Text style={[styles.verdict, { color: C.warn }]}>Let op: {t.price_gap_hours} uur prijsdata ontbreekt in de laatste 30 dagen; de voorspelling kan daardoor ernaast zitten.</Text>}
      <Small>Bullseye exact is bij een vlakke middagdip een muntworp (de meeste missers zijn één uur verschoven). "Binnen 1 uur" en "kosten van de misser" (wat je extra betaalt door in ons venster te laden) zeggen meer over wat een gebruiker merkt.</Small>
      <Small>Bijgewerkt {labelDay(t.generated_at)} {t.generated_at.slice(11, 16)}. {sd.ours.headline?.n_hours ?? 0} uur gescoord. WattWanneer-cijfers van wattwanneer.nl{w?.generated_at ? ` (${w.generated_at.slice(0, 16).replace('T', ' ')})` : ''}; de kolom "WW (zelf)" bestaat alleen voor 7 dagen.</Small>
    </View>
  );
}

function HorizonTable({ data, period }: { data: Forecast; period: string }) {
  const t = data.track;
  const sd = sides(data, period);
  if (!t || !sd) return <P muted>Nog geen live meting.</P>;
  const keys = Object.keys(sd.ours.by_horizon).sort((a, b) => +a - +b);
  return (
    <View>
      <View style={styles.trow}>
        <Text style={[styles.tcell, styles.thead, { textAlign: 'left' }]}>Dag</Text>
        <Text style={[styles.tcell, styles.thead]}>Fout WattNu</Text>
        <Text style={[styles.tcell, styles.thead]}>Fout WW</Text>
        <Text style={[styles.tcell, styles.thead]}>Bullseye WattNu</Text>
        <Text style={[styles.tcell, styles.thead]}>Bullseye WW</Text>
        <Text style={[styles.tcell, styles.thead]}>±1u WattNu</Text>
        <Text style={[styles.tcell, styles.thead]}>±1u WW</Text>
      </View>
      {keys.map((k) => {
        const o = sd.ours.by_horizon[k], w = sd.ww.by_horizon[k];
        const beter = o?.mae != null && w?.mae != null && o.mae <= w.mae;
        return (
          <View key={k} style={styles.trow}>
            <Text style={[styles.tcell, { textAlign: 'left' }]}>+{k}</Text>
            <Text style={[styles.tcell, styles.tbold, !beter && { color: C.ink }]}>{ct(o?.mae)}</Text>
            <Text style={styles.tcell}>{ct(w?.mae)}</Text>
            <Text style={styles.tcell}>{pct(o?.bullseye)}</Text>
            <Text style={styles.tcell}>{pct(w?.bullseye)}</Text>
            <Text style={styles.tcell}>{pct(o?.bullseye_1h)}</Text>
            <Text style={styles.tcell}>{pct(w?.bullseye_1h)}</Text>
          </View>
        );
      })}
      <Small>Groen = WattNu zat die dag vooruit gemiddeld dichter bij de echte prijs dan WattWanneer.</Small>
    </View>
  );
}

const styles = StyleSheet.create({
  input: { borderWidth: 1, borderColor: C.line, borderRadius: 10, padding: 12, fontSize: 18, marginVertical: 10, backgroundColor: '#fff' },
  btn: { backgroundColor: C.accent, borderRadius: 999, paddingVertical: 12, alignItems: 'center', marginBottom: 8 },
  btnT: { color: '#fff', fontWeight: '700', fontSize: 16 },
  trow: { flexDirection: 'row', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.line, gap: 6 },
  tcell: { flex: 1, fontSize: 14, color: C.ink, textAlign: 'right' },
  thead: { color: C.muted, fontSize: 11, textTransform: 'uppercase' },
  tbold: { fontWeight: '700', color: C.accent },
  verdict: { marginTop: 10, fontSize: 16, fontWeight: '700', color: C.ink },
});
