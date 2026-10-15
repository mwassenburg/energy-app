import { StyleSheet } from 'react-native';
import { C } from '../theme';

// Knop "Zon aan/uit" boven de prijsgrafiek (backlog 10).
export const sunStyles = StyleSheet.create({
  pill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: '#E8D48F', backgroundColor: '#fff' },
  pillOn: { backgroundColor: '#FFF4CC', borderColor: C.sun },
  pillT: { fontSize: 14, fontWeight: '700', color: C.muted },
  pillTOn: { color: C.sunInk },
});
