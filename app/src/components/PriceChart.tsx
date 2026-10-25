import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, LayoutChangeEvent, Platform, GestureResponderEvent } from 'react-native';
import Svg, { Rect, Line, Text as SvgText, G, Circle, Path } from 'react-native-svg';
import type { Hour } from '../types';
import { C } from '../theme';
import { fmt, hourOf, labelDay, labelTiny, labelDow, dateKey } from '../lib';
import { dayLabel, pickDayLabelMode } from '../chart';
import { useSettings } from '../settings';

type Props = {
  hours: Hour[];
  transform: (p: number) => number; // bare -> displayed price
  highlight?: { start: number; end: number } | null; // index range [start, end)
  highlights?: { start: number; end: number }[]; // multiple ranges (laadplan)
  nowIndex?: number;
  height?: number;
  mode: 'week' | 'day' | 'quarter';
  solar?: number[]; // backlog 10: verwachte zonnestroom in kWh per staaf (zelfde volgorde als hours)
};

const FONT = Platform.select({ web: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif', default: undefined });
const ct = (v: number) => `${(v * 100).toFixed(1).replace('.', ',')} ct`;

/**
 * Staafgrafiek met prijzen. Backlog 33: schuif met je vinger (of beweeg de muis) over de grafiek;
 * een bolletje volgt de grafiek en toont tijd en prijs, zonder precies op een staaf te hoeven mikken.
 */
export default function PriceChart({ hours, transform, highlight, highlights, nowIndex, height = 230, mode, solar }: Props) {
  const { simple } = useSettings();
  const [width, setWidth] = useState(0);
  const [sel, setSel] = useState<number | null>(null);
  const vals = useMemo(() => hours.map((h) => transform(h.price)), [hours, transform]);
  const fs = simple ? 13 : 12; // asfont (31)
  const padL = 44, padR = 8, padT = 44, padB = 28;
  const w = Math.max(width - padL - padR, 10);
  const hgt = height - padT - padB;
  const max = Math.max(0.05, ...vals);
  const min = Math.min(0, ...vals);
  const y = (v: number) => padT + (max - v) / (max - min) * hgt;
  const bw = w / Math.max(hours.length, 1);
  // Zon (10): eigen schaal, tekent als gele lijn met lichte vulling over de prijzen heen.
  const sMax = solar ? Math.max(0.05, ...solar) : 0;
  const ys = (k: number) => padT + hgt - (k / sMax) * hgt * 0.92;
  const solarPath = useMemo(() => {
    if (!solar || !solar.some((k) => k > 0.01) || width === 0) return null;
    const pts = solar.map((k, i) => `${(padL + i * bw + bw / 2).toFixed(1)},${ys(k).toFixed(1)}`);
    const line = `M${pts.join(' L')}`;
    const area = `${line} L${(padL + (solar.length - 1) * bw + bw / 2).toFixed(1)},${padT + hgt} L${(padL + bw / 2).toFixed(1)},${padT + hgt} Z`;
    return { line, area };
  }, [solar, width, bw, sMax]); // eslint-disable-line react-hooks/exhaustive-deps
  const ticks = useMemo(() => {
    const step = niceStep((max - min) / 4);
    const out: number[] = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(4));
    return out;
  }, [max, min]);

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  const dayStarts = useMemo(() => hours.map((h, i) => (i === 0 || dateKey(h.time) !== dateKey(hours[i - 1].time) ? i : -1)).filter((i) => i >= 0), [hours]);
  // Backlog 63: één labelvorm voor de hele as, gekozen op de smalste dag en het langste label.
  const dagVorm = useMemo(() => {
    if (mode !== 'week' || !dayStarts.length) return 'kort' as const;
    const breedtes = dayStarts.map((i, j) => ((dayStarts[j + 1] ?? hours.length) - i) * bw);
    const vol = dayStarts.map((i) => labelTiny(hours[i].time).length);
    const kort = dayStarts.map((i) => labelDow(hours[i].time).length);
    return pickDayLabelMode(Math.min(...breedtes), fs, Math.max(...vol), Math.max(...kort));
  }, [mode, dayStarts, hours, bw, fs]);

  const pick = (x: number) => {
    if (!hours.length) return;
    const i = Math.floor((x - padL) / bw);
    setSel(Math.max(0, Math.min(hours.length - 1, i)));
  };
  const fromEvent = (e: GestureResponderEvent) => pick(e.nativeEvent.locationX);
  // Web: pointer events voor muis én vinger. Muis volgt al bij bewegen; een vinger zodra hij de grafiek raakt en schuift.
  const webPick = (e: any) => { const r = e.currentTarget.getBoundingClientRect(); pick(e.clientX - r.left); };
  const touchHandlers = Platform.OS === 'web'
    ? {
      onPointerDown: (e: any) => { webPick(e); try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch {} },
      onPointerMove: (e: any) => { if (e.pointerType === 'mouse' || e.buttons > 0 || e.pressure > 0) webPick(e); },
    }
    : {
      onStartShouldSetResponder: () => true,
      onMoveShouldSetResponder: () => true,
      onResponderGrant: fromEvent,
      onResponderMove: fromEvent,
      onResponderTerminationRequest: () => true,
    };

  const selected = sel != null ? hours[sel] : null;
  let tip: React.ReactNode = null;
  if (selected && sel != null) {
    const v = vals[sel];
    const cx = padL + sel * bw + bw / 2;
    const cy = y(v);
    const when = `${labelDay(selected.time)} ${mode === 'quarter' ? selected.time.slice(11, 16) : hourOf(selected.time) + 'u'}`;
    const sk = solar?.[sel];
    const label = `${when} · ${ct(v)}${selected.source === 'forecast' ? ' verwacht' : ''}${sk != null && sk >= 0.05 ? ` · zon ${sk.toFixed(1).replace('.', ',')} kWh` : ''}`;
    const tipW = Math.min(label.length * (fs * 0.6) + 20, width - 8);
    const tx = Math.min(Math.max(cx - tipW / 2, 4), width - tipW - 4);
    const dotColor = v < 0 ? C.neg : selected.source === 'epex' ? C.epex : '#5E9A80';
    tip = (
      <G>
        <Line x1={cx} x2={cx} y1={padT - 6} y2={padT + hgt} stroke={C.ink} strokeWidth={1} strokeDasharray="3 3" opacity={0.5} />
        <Circle cx={cx} cy={cy} r={7} fill={dotColor} stroke="#fff" strokeWidth={2.5} />
        <Rect x={tx} y={4} width={tipW} height={fs + 14} rx={8} fill={C.ink} />
        <SvgText fontFamily={FONT} x={tx + tipW / 2} y={4 + fs + 3} fontSize={fs} fontWeight="700" fill="#fff" textAnchor="middle">{label}</SvgText>
      </G>
    );
  }

  return (
    <View onLayout={onLayout} style={{ width: '100%' }}>
      {width > 0 && (
        <View
          style={styles.touch}
          {...(touchHandlers as any)}
          accessibilityLabel="Prijsgrafiek. Schuif over de grafiek om de prijs per uur te zien."
        >
          <Svg width={width} height={height} pointerEvents="none">
            {ticks.map((t) => (
              <G key={t}>
                <Line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} stroke={C.line} strokeWidth={1} />
                <SvgText fontFamily={FONT} x={padL - 6} y={y(t) + 4} fontSize={fs} fill={C.muted} textAnchor="end">{fmt(t)}</SvgText>
              </G>
            ))}
            {[...(highlight ? [highlight] : []), ...(highlights ?? [])].map((r, i) => (
              <Rect key={`hl${i}`} x={padL + r.start * bw} y={padT} width={(r.end - r.start) * bw} height={hgt} fill={C.accentSoft} opacity={0.9} />
            ))}
            {hours.map((h, i) => {
              const v = vals[i];
              const isNow = i === nowIndex;
              const past = nowIndex != null && i < nowIndex;
              const color = v < 0 ? C.neg : h.source === 'epex' ? C.epex : C.forecast;
              return (
                <Rect key={h.time} x={padL + i * bw + bw * 0.12} y={Math.min(y(v), y(0))} width={bw * 0.76} height={Math.max(1, Math.abs(y(v) - y(0)))}
                  fill={color} opacity={past ? 0.35 : sel === i ? 1 : 0.85} stroke={isNow ? C.ink : 'none'} strokeWidth={isNow ? 1.5 : 0} />
              );
            })}
            <Line x1={padL} x2={width - padR} y1={y(0)} y2={y(0)} stroke={C.muted} strokeWidth={1} />
            {solarPath && (
              <G>
                <Path d={solarPath.area} fill={C.sun} opacity={0.18} />
                <Path d={solarPath.line} stroke={C.sunInk} strokeWidth={2} fill="none" />
                <SvgText fontFamily={FONT} x={width - padR} y={padT - 8} fontSize={fs - 1} fill={C.sunInk} textAnchor="end">{`zon tot ${sMax.toFixed(1).replace('.', ',')} kWh/u`}</SvgText>
              </G>
            )}
            {mode === 'week'
              ? dayStarts.map((i, j) => {
                const next = dayStarts[j + 1] ?? hours.length;
                const dayW = (next - i) * bw;
                // Backlog 63, Joris: "duidelijke verticale lijnen en dag onder de grafiek. Mensen zonder
                // kennis snappen niet waar ze naar kijken anders." Dus: een doorgetrokken scheiding die
                // tot onder de as doorloopt, zodat het label zichtbaar bij zijn eigen dag hoort, en de
                // dagnaam in de inktkleur in plaats van grijs. pickDayLabel kiest de vorm die past.
                const label = dayLabel(dagVorm, labelTiny(hours[i].time), labelDow(hours[i].time), j % 2 === 0);
                const scheiding = i > 0
                  ? <Line x1={padL + i * bw} x2={padL + i * bw} y1={padT} y2={height - fs - 8} stroke={C.dayLine} strokeWidth={1} />
                  : null;
                if (!label) return scheiding ? <G key={i}>{scheiding}</G> : null;
                const want = padL + i * bw + dayW / 2;
                const halfText = (label.length * fs * 0.62) / 2;
                const x = Math.min(Math.max(want, padL + halfText), width - padR - halfText);
                return (
                  <G key={i}>
                    {scheiding}
                    <SvgText fontFamily={FONT} x={x} y={height - 6} fontSize={fs} fontWeight="600" fill={C.ink} textAnchor="middle">{label}</SvgText>
                  </G>
                );
              })
              : hours.map((h, i) => ({ h, i })).filter(({ i }) => i % (mode === 'quarter' ? 12 : 3) === 0).map(({ h, i }) => (
                <SvgText fontFamily={FONT} key={h.time} x={padL + i * bw + bw / 2} y={height - 8} fontSize={fs} fill={C.muted} textAnchor="middle">{hourOf(h.time)}u</SvgText>
              ))}
            {tip}
          </Svg>
        </View>
      )}
      <Text style={[styles.hint, simple && styles.hintBig]}>Schuif met je vinger over de grafiek voor tijd en prijs. Donkergroen = zeker, lichtgroen = verwacht.{solarPath ? ' Geel = verwachte stroom van je zonnepanelen.' : ''}</Text>
    </View>
  );
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

const styles = StyleSheet.create({
  // touchAction pan-y: op een telefoon kun je verticaal blijven scrollen; horizontaal schuiven over de grafiek kiest het uur
  touch: { width: '100%', ...(Platform.OS === 'web' ? ({ touchAction: 'pan-y', cursor: 'crosshair', userSelect: 'none' } as any) : {}) },
  hint: { color: C.muted, fontSize: 13, marginTop: 4 },
  hintBig: { fontSize: 15 },
});
