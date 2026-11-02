// Wordt na de EPEX-publicatie aangeroepen door de GitHub Action (daily.yml) met PUSH_SECRET.
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { withErrors } from '../_lib/report';
import webpush from 'web-push';
import { loadSubscribers, saveSubscriber, deleteSubscriber, composeMessage } from '../_lib/push';
import { ageHours, forecast } from '../_lib/forecast';

export const config = { maxDuration: 60 };

// D39: fouten gaan naar ntfy, zodat een stille storing (zoals de Blob-limiet van 1 november) opvalt.
export default withErrors('api/push/send', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const secret = process.env.PUSH_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'unauthorized' });
  const pub = process.env.VAPID_PUBLIC_KEY, priv = process.env.VAPID_PRIVATE_KEY;
  if (!pub || !priv) return res.status(500).json({ error: 'VAPID keys missing' });
  webpush.setVapidDetails('mailto:mattijs@wassenburg.com', pub, priv);

  // D18: forecast.json is niet meer openbaar. De voorspelling zit in deze deploy; een instantie die
  // nog op de oude deploy draait heeft dus ook de oude voorspelling, en de 409 hieronder blijft doen
  // wat hij deed: wachten tot de nieuwe deploy live is.
  const fc = forecast() as any;
  const ageH = ageHours(fc);
  const force = req.query.force === '1';
  if (ageH > 3 && !force) return res.status(409).json({ error: 'forecast not fresh yet', ageH: Math.round(ageH * 10) / 10 });

  const today = new Date().toISOString().slice(0, 10);
  const subs = await loadSubscribers();
  let sent = 0, skipped = 0, removed = 0, failed = 0;
  for (const s of subs) {
    if (s.lastSent === today && !force) { skipped++; continue; }
    const msg = composeMessage(fc, s.settings);
    if (!msg) { skipped++; continue; }
    try {
      await webpush.sendNotification(s.sub as any, JSON.stringify(msg), { TTL: 6 * 3600 });
      await saveSubscriber({ ...s, lastSent: today });
      sent++;
    } catch (e: any) {
      if (e?.statusCode === 404 || e?.statusCode === 410) { await deleteSubscriber(s.sub.endpoint); removed++; } else failed++;
    }
  }
  return res.status(200).json({ ok: true, sent, skipped, removed, failed, total: subs.length });
});
