// Pure rekenhulp voor de grafiek, los van de schermcode zodat het te testen is.

/**
 * Backlog 63: welke vorm de daglabels onder de weekgrafiek krijgen.
 *
 * Wat er mis was: het label verscheen alleen als een dag minstens 44 px breed was. Op een telefoon
 * van 360 px is een dag ongeveer 35 px, dus viel elk label weg en zag Joris niet welke dag welke was.
 *
 * De keuze geldt voor de héle as, niet per dag. Een eerste versie koos per dag, en dan kreeg
 * 1 november "zo 1" terwijl de rest "zo" was: "zo 1" is nu eenmaal korter dan "zo 25". Dat leest als
 * een fout. Daarom rekenen we met de smalste dag en het langste label.
 *
 * Breedte van tekst geschat op 0,62 x fontgrootte per teken.
 */
export type DagLabelVorm = 'vol' | 'kort' | 'omdedag';

export function pickDayLabelMode(smalsteDagW: number, fs: number, langsteVol: number, langsteKort: number): DagLabelVorm {
  const past = (tekens: number) => tekens * fs * 0.62 <= smalsteDagW - 2;
  if (past(langsteVol)) return 'vol';
  if (past(langsteKort)) return 'kort';
  return 'omdedag';
}

/** Het label voor één dag, gegeven de vorm die voor de hele as gekozen is. */
export function dayLabel(vorm: DagLabelVorm, vol: string, kort: string, even: boolean): string | null {
  if (vorm === 'vol') return vol;
  if (vorm === 'kort') return kort;
  return even ? vol : null;
}
