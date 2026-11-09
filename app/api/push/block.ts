// Backlog 44, 47 en 52: elke 15 minuten aangeroepen door cron-job.org (Authorization: Bearer PUSH_SECRET of
// CRONJOB_ORG_SECRET). Stuurt per abonnee hooguit één blokmelding per dag (goedkoopste blok begint over
// ~30 minuten), op zondag tussen 19:00 en 20:00 één weekbericht, en per laadplan één seintje kort voordat
// het laden begint (52; bij een nachtplan om 22:00). Vercel Hobby-crons kunnen alleen
// dagelijks, vandaar cron-job.org.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { withErrors } from '../_lib/report';
import webpush from 'web-push';
import { loadSubscribers, saveSubscriber, deleteSubscriber, blockMessage, weeklyMessage, planStartMessage, touchHeartbeat } from '../_lib/push';
import { forecast } from '../_lib/forecast';

export const config = { maxDuration: 60 };

// D39: fouten gaan naar ntfy, zodat een stille storing (zoals de Blob-limiet van 1 november) opvalt.
export default withErrors('api/push/block', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'POST or GET' });
  const secrets = [process.env.PUSH_SECRET, process.env.CRONJOB_ORG_SECRET].filter((s): s is string => !!s);
  if (!secrets.length || !secrets.some((s) => req.headers.authorization === `Bearer ${s}`)) return res.status(401).json({ error: 'unauthorized' });
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return res.status(500).json({ error: 'VAPID keys missing' });
  webpush.setVapidDetails('mailto:mattijs@wassenburg.com', pub, priv);

  // D18: forecast.json is niet meer openbaar. De voorspelling zit in deze deploy (zie _lib/forecast).
  const fc = forecast() as any;

  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const subs = await loadSubscribers();
  let block = 0, weekly = 0, plan = 0, removed = 0, failed = 0, candidates = 0;
  for (const s of subs) {
    const wantsPlan = s.settings.hasEV && s.settings.planAlert?.enabled !== false && ((s.settings.plans?.length ?? 0) > 0 || s.settings.routine?.enabled);
    if (!s.settings.blockAlert?.enabled && !s.settings.weekly && !wantsPlan) continue;
    candidates++;
    // Backlog 52: seintje "jouw laadplan begint", los van de andere meldingen; per plan hooguit één keer.
    if (wantsPlan) {
      try {
        const ps = planStartMessage(fc, s.settings, s.planSent ?? []);
        if (ps) {
          await webpush.sendNotification(s.sub as any, JSON.stringify(ps.msg), { TTL: 1800 });
          s.planSent = [ps.key, ...(s.planSent ?? [])].slice(0, 20);
          await saveSubscriber(s);
          plan++;
        }
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) { await deleteSubscriber(s.sub.endpoint); removed++; continue; } else failed++;
      }
    }
    const todo: { msg: ReturnType<typeof blockMessage>; mark: 'lastBlockSent' | 'lastWeeklySent' }[] = [];
    if (s.settings.blockAlert?.enabled && s.lastBlockSent !== today) todo.push({ msg: blockMessage(fc, s.settings), mark: 'lastBlockSent' });
    if (s.settings.weekly && s.lastWeeklySent !== today) todo.push({ msg: weeklyMessage(fc, s.settings), mark: 'lastWeeklySent' });
    for (const t of todo) {
      if (!t.msg) continue;
      try {
        await webpush.sendNotification(s.sub as any, JSON.stringify(t.msg), { TTL: 1800 });
        await saveSubscriber({ ...s, [t.mark]: today }); (s as any)[t.mark] = today;
        if (t.mark === 'lastBlockSent') block++; else weekly++;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) { await deleteSubscriber(s.sub.endpoint); removed++; break; } else failed++;
      }
    }
  }
  // D42: pas hier, zodat de hartslag alleen staat als de run ook echt is uitgelopen.
  await touchHeartbeat('push-block');
  return res.status(200).json({ ok: true, candidates, block, weekly, plan, removed, failed, total: subs.length });
});
