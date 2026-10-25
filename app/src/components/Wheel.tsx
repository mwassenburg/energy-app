import React, { useEffect, useRef } from 'react';
import { View, Text, ScrollView, Pressable, StyleSheet, type NativeSyntheticEvent, type NativeScrollEvent } from 'react-native';
import { C } from '../theme';

// Draaiwiel zoals bij een wekker (backlog 9): één kolom die verticaal scrolt en op het middelste
// item vastklikt. Werkt op web (react-native-web ScrollView) en native zonder extra pakketten:
// na het scrollen wacht een korte timer en springt het wiel naar het dichtstbijzijnde item.
// Tikken op een item kiest het ook, zodat het zonder slepen bediend kan worden.

export const WHEEL_ITEM_H = 46;
const VISIBLE = 3;

export function Wheel<T extends string | number>({ options, value, onChange, big, testID }: {
  options: { v: T; l: string }[]; value: T; onChange: (v: T) => void; big?: boolean; testID?: string;
}) {
  // ComponentRef in plaats van ScrollView: vanaf Expo 58 zijn de RN-componenten
  // functiecomponenten en is de ref geen klasse-instantie meer. Werkt op beide versies.
  const ref = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastY = useRef(0);
  const programmatic = useRef(false);
  const mounted = useRef(false);
  const index = Math.max(0, options.findIndex((o) => o.v === value));

  const scrollToIndex = (i: number, animated: boolean) => {
    programmatic.current = true;
    ref.current?.scrollTo({ y: i * WHEEL_ITEM_H, animated });
    setTimeout(() => { programmatic.current = false; }, animated ? 350 : 50);
  };

  // Volg een waarde die van buiten verandert (snelkeuze) of een gewijzigde optielijst.
  useEffect(() => {
    const want = index * WHEEL_ITEM_H;
    if (!mounted.current) {
      // eerste keer: zonder animatie op de gekozen waarde zetten (contentOffset werkt niet overal op web)
      mounted.current = true;
      const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (f: () => void) => setTimeout(f, 0);
      raf(() => scrollToIndex(index, false));
      return;
    }
    if (Math.abs(lastY.current - want) > 1) scrollToIndex(index, true);
  }, [index, options.length]);

  const commit = (y: number) => {
    const i = Math.min(options.length - 1, Math.max(0, Math.round(y / WHEEL_ITEM_H)));
    if (Math.abs(y - i * WHEEL_ITEM_H) > 1) scrollToIndex(i, true);
    if (options[i] && options[i].v !== value) onChange(options[i].v);
  };
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    lastY.current = e.nativeEvent.contentOffset.y;
    if (programmatic.current) return;
    if (settle.current) clearTimeout(settle.current);
    const y = lastY.current;
    settle.current = setTimeout(() => commit(y), 140);
  };

  const h = WHEEL_ITEM_H * VISIBLE;
  return (
    <View style={[styles.wrap, { height: h }]} testID={testID}>
      <View pointerEvents="none" style={[styles.band, { top: WHEEL_ITEM_H, height: WHEEL_ITEM_H }]} />
      <ScrollView ref={ref} showsVerticalScrollIndicator={false} onScroll={onScroll} scrollEventThrottle={16}
        onMomentumScrollEnd={(e) => commit(e.nativeEvent.contentOffset.y)}
        contentOffset={{ x: 0, y: index * WHEEL_ITEM_H }}
        contentContainerStyle={{ paddingVertical: WHEEL_ITEM_H }} nestedScrollEnabled>
        {options.map((o, i) => (
          <Pressable key={String(o.v)} onPress={() => { onChange(o.v); scrollToIndex(i, true); }} style={styles.item} accessibilityRole="button" accessibilityState={{ selected: o.v === value }}>
            <Text style={[styles.itemT, big && styles.itemTBig, o.v === value && styles.itemOn, o.v === value && big && styles.itemOnBig]} numberOfLines={1}>{o.l}</Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, overflow: 'hidden', borderRadius: 12, backgroundColor: '#F4F6F3', position: 'relative' },
  band: { position: 'absolute', left: 6, right: 6, borderTopWidth: 2, borderBottomWidth: 2, borderColor: C.accent, zIndex: 1 },
  item: { height: WHEEL_ITEM_H, alignItems: 'center', justifyContent: 'center' },
  itemT: { fontSize: 18, color: '#9AA39D', fontWeight: '600' },
  itemTBig: { fontSize: 20 },
  itemOn: { color: C.ink, fontWeight: '800', fontSize: 21 },
  itemOnBig: { fontSize: 24 },
});
