// Wekelijkse back-up van de pushabonnees (D32). Deze route geeft de abonnees terug aan
// .github/workflows/backup-subs.yml, die ze als artifact in GitHub bewaart (90 dagen). Zo staat de
// back-up los van Vercel en van Redis, waar de abonnees zelf staan (D39): raakt die store kwijt of
// op slot, dan is de back-up er nog. Tot november 2026 schreef deze route naar Vercel Blob, maar die
// store ging op slot toen de limiet van het Hobby-plan bereikt was.
//
// Aangeroepen via /api/cron/backup-subs (zie api/cron/refresh.ts) door
// .github/workflows/backup-subs.yml, met Authorization: Bearer PUSH_SECRET.
import { loadSubscribers } from './push';

export type BackupResult = { ok: true; at: string; count: number; subs: unknown[] };

export async function backupSubscribers(): Promise<BackupResult> {
  const subs = await loadSubscribers();
  return { ok: true, at: new Date().toISOString(), count: subs.length, subs };
}
