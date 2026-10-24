// Pure rekenhulp voor de grafiek, los van de schermcode zodat het te testen is.

/**
 * Backlog 63: welk daglabel er onder de weekgrafiek past.
 *
 * Wat er mis was: het label verscheen alleen als een dag minstens 44 px breed was. Op een telefoon
 * van 360 px is een dag ongeveer 35 px, dus viel élk label weg en zag Joris niet welke dag welke was.
 * Nu kiest de breedte de vorm: "do 15" als dat past, anders "do", en als zelfs dat niet past elke
 * tweede dag het volle label. Breedte van tekst geschat op 0,62 × fontgrootte per teken.
 */
export function pickDayLabel(dayW: number, fs: number, full: string, short: string, even: boolean): string | null {
  const fits = (text: string) => text.length * fs * 0.62 <= dayW - 2;
  if (fits(full)) return full;
  if (fits(short)) return short;
  return even ? full : null;
}
