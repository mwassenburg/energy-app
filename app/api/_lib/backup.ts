// Wekelijkse back-up van de pushabonnees (D32). Is de Blob-store weg, dan krijgt geen enkele tester
// nog een melding en weten we niet eens wie het waren. Eén bestand per week in dezelfde store, de
// laatste acht blijven staan.
//
// Aangeroepen via /api/cron/backup-subs (zie api/cron/refresh.ts) door
// .github/workflows/backup-subs.yml, met Authorization: Bearer PUSH_SECRET.
import { del, list, put } from '@vercel/blob';
import { loadSubscribers } from './push';

const PREFIX = 'backup/subs-';
const KEEP = 8;

export type BackupResult = { ok: true; path: string; count: number; removed: number };

export async function backupSubscribers(): Promise<BackupResult> {
  const subs = await loadSubscribers();
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const path = `${PREFIX}${day}.json`;
  await put(path, JSON.stringify({ at: new Date().toISOString(), count: subs.length, subs }), {
    access: 'private', allowOverwrite: true, contentType: 'application/json',
  });
  // Oudere back-ups opruimen, zodat de store niet volloopt.
  let removed = 0;
  try {
    const page = await list({ prefix: PREFIX, limit: 100 });
    const old = page.blobs.map((b) => b.pathname).sort().reverse().slice(KEEP);
    for (const p of old) { await del(p); removed++; }
  } catch (e) {
    console.warn('[back-up] opruimen mislukt', e);
  }
  return { ok: true, path, count: subs.length, removed };
}
