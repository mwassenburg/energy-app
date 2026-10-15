// Backlog 44 en 47: elke 15 minuten aangeroepen door cron-job.org (Authorization: Bearer PUSH_SECRET of
// CRONJOB_ORG_SECRET). Stuurt per abonnee hooguit één blokmelding per dag (goedkoopste blok begint over
// ~30 minuten) en op zondag tussen 19:00 en 20:00 één weekbericht. Vercel Hobby-crons kunnen alleen
// dagelijks, vandaar cron-job.org.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import webpush from 'web-push';
import { loadSubscribers, saveSubscriber, deleteSubscriber, blockMessage, weeklyMessage } from '../_lib/push';

export const config = { maxDuration: 60 };

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'POST or GET' });
  const secrets = [process.env.PUSH_SECRET, process.env.CRONJOB_ORG_SECRET].filter((s): s is string => !!s);
  if (!secrets.length || !secrets.some((s) => req.headers.authorization === `Bearer ${s}`)) return res.status(401).json({ error: 'unauthorized' });
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return res.status(500).json({ error: 'VAPID keys missing' });
  webpush.setVapidDetails('mailto:mattijs@wassenburg.com', pub, priv);

  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL ?? process.env.VERCEL_URL;
  const fr = await fetch(`https://${host}/forecast.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!fr.ok) return res.status(502).json({ error: `forecast ${fr.status}` });
  const fc = await fr.json();

  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Amsterdam', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const subs = await loadSubscribers();
  let block = 0, weekly = 0, removed = 0, failed = 0, candidates = 0;
  for (const s of subs) {
    if (!s.settings.blockAlert?.enabled && !s.settings.weekly) continue;
    candidates++;
    const todo: { msg: ReturnType<typeof blockMessage>; mark: 'lastBlockSent' | 'lastWeeklySent' }[] = [];
    if (s.settings.blockAlert?.enabled && s.lastBlockSent !== today) todo.push({ msg: blockMessage(fc, s.settings), mark: 'lastBlockSent' });
    if (s.settings.weekly && s.lastWeeklySent !== today) todo.push({ msg: weeklyMessage(fc, s.settings), mark: 'lastWeeklySent' });
    for (const t of todo) {
      if (!t.msg) continue;
      try {
        await webpush.sendNotification(s.sub as any, JSON.stringify(t.msg), { TTL: 1800 });
        await saveSubscriber({ ...s, [t.mark]: today });
        if (t.mark === 'lastBlockSent') block++; else weekly++;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) { await deleteSubscriber(s.sub.endpoint); removed++; break; } else failed++;
      }
    }
  }
  return res.status(200).json({ ok: true, candidates, block, weekly, removed, failed, total: subs.length });
}
