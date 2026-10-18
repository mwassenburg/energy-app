// Pushmeldingen (web push via de service worker). Publieke VAPID-sleutel is publiek; de privésleutel staat alleen op Vercel.
import type { Settings } from './settings';

export const VAPID_PUBLIC = 'BNuEsshbL61BtIeg6W6DoLKNURAYjyvveGMlnvQwqZz36WlEzYDGyofYmphgih7eg0ZUuMIBv1-LzOTpqA-E9PE';
const BASE = (process.env.EXPO_PUBLIC_API_BASE ?? '').replace(/\/$/, '');

export function pushSupported(): boolean {
  return typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
export function isIosNotInstalled(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = (window.matchMedia?.('(display-mode: standalone)').matches) || (navigator as any).standalone === true;
  return ios && !standalone;
}

function toKey(b64: string): Uint8Array {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

/** Alleen wat de server nodig heeft voor het bericht; geen kenteken, merk, model of zonnepanelen. */
export function pushSettings(s: Settings) {
  const { plate, make, model, year, rangeKm, solarPanels, solarWp, solarMode, solarPlanes, solarMaxKw, solarLat, solarLon, solarPlace, ...profile } = s.profile;
  return { hasEV: s.hasEV, routine: s.routine, profile, alerts: s.alerts !== false, blockAlert: s.blockAlert, weekly: !!s.weekly };
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function enablePush(s: Settings): Promise<void> {
  if (!pushSupported()) throw new Error('Deze browser ondersteunt geen meldingen.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Meldingen zijn geweigerd. Zet ze aan in de browserinstellingen van deze site.');
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(VAPID_PUBLIC) as BufferSource }));
  await post(sub, s);
}

export async function syncPush(s: Settings): Promise<void> {
  if (!pushSupported()) return;
  const sub = await currentSubscription();
  if (sub) await post(sub, s);
}

export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  const sub = await currentSubscription();
  if (!sub) return;
  await fetch(`${BASE}/api/push/subscribe`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }).catch(() => {});
  await sub.unsubscribe();
}

async function post(sub: PushSubscription, s: Settings): Promise<void> {
  const r = await fetch(`${BASE}/api/push/subscribe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON(), settings: pushSettings(s) }) });
  if (!r.ok) throw new Error('Aanmelden voor meldingen is mislukt. Probeer het later opnieuw.');
}
