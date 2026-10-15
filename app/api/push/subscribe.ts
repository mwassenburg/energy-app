import type { VercelRequest, VercelResponse } from '@vercel/node';
import { saveSubscriber, deleteSubscriber, getSubscriber } from '../_lib/push';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'POST') {
      const { subscription, settings } = req.body ?? {};
      if (!subscription?.endpoint || !subscription?.keys?.p256dh || !settings?.profile || !settings?.routine) return res.status(400).json({ error: 'bad request' });
      if (!/^https:\/\//.test(subscription.endpoint) || JSON.stringify(req.body).length > 8000) return res.status(400).json({ error: 'bad request' });
      // Instellingen bijwerken mag de "al verstuurd vandaag"-velden niet wissen, anders komt een melding twee keer.
      const prev = await getSubscriber(subscription.endpoint);
      await saveSubscriber({ sub: subscription, settings: { hasEV: !!settings.hasEV, routine: settings.routine, profile: settings.profile, alerts: settings.alerts !== false, blockAlert: settings.blockAlert, weekly: !!settings.weekly },
        createdAt: prev?.createdAt ?? new Date().toISOString(), lastSent: prev?.lastSent, lastBlockSent: prev?.lastBlockSent, lastWeeklySent: prev?.lastWeeklySent });
      return res.status(200).json({ ok: true });
    }
    if (req.method === 'DELETE') {
      const { endpoint } = req.body ?? {};
      if (typeof endpoint !== 'string') return res.status(400).json({ error: 'bad request' });
      await deleteSubscriber(endpoint);
      return res.status(200).json({ ok: true });
    }
    return res.status(405).json({ error: 'POST or DELETE' });
  } catch (e: any) {
    return res.status(500).json({ error: e?.message ?? 'failed' });
  }
}
