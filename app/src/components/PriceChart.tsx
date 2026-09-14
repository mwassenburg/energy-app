import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, LayoutChangeEvent } from 'react-native';
import Svg, { Rect, Line, Text as SvgText, G } from 'react-native-svg';
import type { Hour } from '../types';
import { C } from '../theme';
import { fmt, hourOf, labelShort, dateKey } from '../lib';

type Props = {
  hours: Hour[];
  transform: (p: number) => number; // bare -> displayed price
  highlight?: { start: number; end: number } | null; // index range [start, end)
  highlights?: { start: number; end: number }[]; // multiple ranges (laadplan)
  nowIndex?: number;
  height?: number;
  mode: 'week' | 'day' | 'quarter';
};

export default function PriceChart({ hours, transform, highlight, highlights, nowIndex, height = 220, mode }: Props) {
  const [width, setWidth] = useState(0);
  const [sel, setSel] = useState<number | null>(null);
  const vals = useMemo(() => hours.map((h) => transform(h.price)), [hours, transform]);
  const padL = 40, padR = 8, padT = 26, padB = 26;
  const w = Math.max(width - padL - padR, 10);
  const hgt = height - padT - padB;
  const max = Math.max(0.05, ...vals);
  const min = Math.min(0, ...vals);
  const y = (v: number) => padT + (max - v) / (max - min) * hgt;
  const bw = w / Math.max(hours.length, 1);
  const ticks = useMemo(() => {
    const step = niceStep((max - min) / 4);
    const out: number[] = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(4));
    return out;
  }, [max, min]);

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);
  const dayStarts = useMemo(() => hours.map((h, i) => (i === 0 || dateKey(h.time) !== dateKey(hours[i - 1].time) ? i : -1)).filter((i) => i >= 0), [hours]);
  const selected = sel != null ? hours[sel] : null;

  return (
    <View onLayout={onLayout} style={{ width: '100%' }}>
      {width > 0 && (
        <Svg width={width} height={height}>
          {ticks.map((t) => (
            <G key={t}>
              <Line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} stroke={C.line} strokeWidth={1} />
              <SvgText x={padL - 6} y={y(t) + 4} fontSize={10} fill={C.muted} textAnchor="end">{fmt(t)}</SvgText>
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
                fill={color} opacity={past ? 0.35 : sel === i ? 1 : 0.85} stroke={isNow ? C.ink : 'none'} strokeWidth={isNow ? 1.5 : 0}
                onPress={() => setSel(sel === i ? null : i)} />
            );
          })}
          <Line x1={padL} x2={width - padR} y1={y(0)} y2={y(0)} stroke={C.muted} strokeWidth={1} />
          {mode === 'week'
            ? dayStarts.map((i, j) => {
              const next = dayStarts[j + 1] ?? hours.length;
              return (
                <G key={i}>
                  {i > 0 && <Line x1={padL + i * bw} x2={padL + i * bw} y1={padT} y2={padT + hgt} stroke={C.line} strokeDasharray="2 3" />}
                  {(next - i) * bw >= 44 && <SvgText x={padL + i * bw + 2} y={height - 8} fontSize={10} fill={C.muted}>{labelShort(hours[i].time)}</SvgText>}
                </G>
              );
            })
            : hours.map((h, i) => ({ h, i })).filter(({ i }) => i % (mode === 'quarter' ? 12 : 3) === 0).map(({ h, i }) => (
              <SvgText key={h.time} x={padL + i * bw + bw / 2} y={height - 8} fontSize={10} fill={C.muted} textAnchor="middle">{hourOf(h.time)}u</SvgText>
            ))}
          {selected && (
            <SvgText x={padL + Math.min(Math.max(sel! * bw, 60), w - 60)} y={16} fontSize={12} fontWeight="600" fill={C.ink} textAnchor="middle">
              {`${labelShort(selected.time)} ${mode === 'quarter' ? selected.time.slice(11, 16) : hourOf(selected.time) + 'u'} · ${fmt(vals[sel!], 3)}/kWh${selected.source === 'forecast' ? ' (verwacht)' : ''}`}
            </SvgText>
          )}
        </Svg>
      )}
      <Text style={styles.hint}>Tik op een balk voor tijd en prijs. Donkergroen = bekende EPEX-prijs, lichtgroen = voorspelling.</Text>
    </View>
  );
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

const styles = StyleSheet.create({ hint: { color: C.muted, fontSize: 12, marginTop: 4 } });
