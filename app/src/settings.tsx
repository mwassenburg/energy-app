import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { load, loadList, save, type LedgerEntry } from './store';
import { DEFAULT_PROFILE, type Profile } from './planner';
import { SUPPLIERS, allIn } from './lib';

export type Level = 'kijken' | 'plannen' | 'vanzelf';
// Weergave: hoeveel er op het scherm komt (los van het gebruiksniveau). Eenvoudig = grote cijfers en kleur, Uitgebreid = alle details.
export type ViewMode = 'eenvoudig' | 'uitgebreid';
export type Routine = { enabled: boolean; days: boolean[]; hour: number; mode: 'full' | 'target'; socTarget: number; socAssumed: number }; // days: ma..zo
export type Settings = {
  onboarded: boolean;
  level: Level;
  hasEV: boolean;
  priceBasis: 'allin' | 'kaal'; // 'kaal' = advanced (bare market price)
  profile: Profile;
  routine: Routine;
  push?: boolean; // meldingen aangezet op dit apparaat
  view: ViewMode;
  showSolar?: boolean; // backlog 10: zonnestroom in de grafiek (standaard aan als er panelen zijn)
  alerts?: boolean; // backlog 35: melding bij negatieve of hoge prijzen (standaard aan zodra meldingen aan staan)
  blockAlert?: BlockAlert; // backlog 44: melding kort voor het goedkoopste blok van de dag (opt-in)
  weekly?: boolean; // backlog 47: weekbericht op zondagavond (opt-in)
  routineChecked?: boolean; // backlog 55 (bij 34): de gebruiker heeft bevestigd dat een routine van vóór 15 okt aan mag blijven
  planAlert?: PlanAlert; // backlog 52: seintje kort voordat je laadplan begint (standaard aan zodra meldingen aan staan)
  ereCtPerKwh?: number; // backlog 62: aanname voor de ERE-opbrengst in cent per geladen kWh
};
/** Backlog 52: seintje voordat het eerste laadvenster van een plan begint. Nachtplannen (start 23:00 tot 07:00): om 22:00. */
export type PlanAlert = { enabled: boolean; leadMin: 15 | 30 | 60 };
export const DEFAULT_PLAN_ALERT: PlanAlert = { enabled: true, leadMin: 30 };
export type BlockAlert = { enabled: boolean; hours: number; days: boolean[]; night?: boolean }; // days: ma..zo
export const DEFAULT_BLOCK_ALERT: BlockAlert = { enabled: false, hours: 3, days: [true, true, true, true, true, true, true], night: false };
// Standaard tot 80%: dat raden de meeste autofabrikanten aan voor dagelijks gebruik. Bestaande routines houden hun eigen keuze.
export const DEFAULT_ROUTINE: Routine = { enabled: false, days: [true, true, true, true, true, false, false], hour: 7, mode: 'target', socTarget: 80, socAssumed: 40 };
export const DEFAULT_SETTINGS: Settings = { onboarded: false, level: 'plannen', hasEV: true, priceBasis: 'allin', profile: DEFAULT_PROFILE, routine: DEFAULT_ROUTINE, view: 'eenvoudig' };
export const QUARTER_SUPPLIERS = new Set(Object.entries(SUPPLIERS).filter(([, v]) => v.quarter).map(([k]) => k));

type Ctx = {
  s: Settings;
  set: (patch: Partial<Settings>) => void;
  setProfile: (patch: Partial<Profile>) => void;
  ledger: LedgerEntry[];
  setLedger: React.Dispatch<React.SetStateAction<LedgerEntry[]>>;
  transform: (p: number) => number;
  unitLabel: string;
  simple: boolean; // weergave Eenvoudig
};
const SettingsContext = createContext<Ctx | null>(null);

export function SettingsProvider({ children }: { children: React.ReactNode }) {
  const [s, setS] = useState<Settings>(() => {
    const stored = load<Settings>('wattnu.settings', DEFAULT_SETTINGS);
    // migrate the earlier profile-only storage
    const oldProfile = load<Profile>('wattnu.profile', DEFAULT_PROFILE);
    return { ...stored, profile: { ...DEFAULT_PROFILE, ...oldProfile, ...stored.profile }, routine: { ...DEFAULT_ROUTINE, ...stored.routine } };
  });
  const [ledger, setLedger] = useState<LedgerEntry[]>(() => loadList<LedgerEntry>('wattnu.ledger'));
  useEffect(() => { save('wattnu.settings', s); }, [s]);
  useEffect(() => { save('wattnu.ledger', ledger); }, [ledger]);

  const value = useMemo<Ctx>(() => {
    const supplier = s.profile.supplier;
    const transform = s.priceBasis === 'allin' ? (p: number) => allIn(p, supplier) : (p: number) => p;
    const unitLabel = s.priceBasis === 'allin' ? `jouw prijs, ${SUPPLIERS[supplier]?.name ?? supplier}` : 'beursprijs';
    return {
      s,
      set: (patch) => setS((prev) => ({ ...prev, ...patch })),
      setProfile: (patch) => setS((prev) => ({ ...prev, profile: { ...prev.profile, ...patch } })),
      ledger, setLedger, transform, unitLabel,
      simple: s.view !== 'uitgebreid',
    };
  }, [s, ledger]);
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): Ctx {
  const c = useContext(SettingsContext);
  if (!c) throw new Error('SettingsProvider missing');
  return c;
}
