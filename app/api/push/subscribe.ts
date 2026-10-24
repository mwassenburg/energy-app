import type { VercelRequest, VercelResponse } from '@vercel/node';
import { saveSubscriber, deleteSubscriber, getSubscriber } from '../_lib/push';
import { LIMITS, limited } from '../_lib/ratelimit';
import { withErrors } from '../_lib/report';

export default withErrors('api/push/subscribe', async (req: VercelRequest, res: VercelResponse) => {
  res.setHeader('Cache-Control', 'no-store');
  if (limited(req, res, LIMITS.subscribe)) return undefined;
  try {
    if (req.method === 'POST') {
      const { subscription, settings } = req.body ?? {};
      if (!subscription?.endpoint || !subscription?.keys?.p256dh || !settings?.profile || !settings?.routine) return res.status(400).json({ error: 'bad request' });
      if (!/^https:\/\//.test(subscription.endpoint) || JSON.stringify(req.body).length > 8000) return res.status(400).json({ error: 'bad request' });
      // Instellingen bijwerken mag de "al verstuurd vandaag"-velden niet wissen, anders komt een melding twee keer.
      const prev = await getSubscriber(subscription.endpoint);
      // Backlog 52: alleen tijden van hooguit 5 komende plannen bewaren.
      const plans = Array.isArray(settings.plans) ? settings.plans.slice(0, 5).filter((p: any) => p && typeof p.id === 'string' && [p.firstStartMs, p.firstEndMs, p.lastEndMs, p.deadlineMs].every((v) => typeof v === 'number'))
        .map((p: any) => ({ id: p.id.slice(0, 16), firstStartMs: p.firstStartMs, firstEndMs: p.firstEndMs, lastEndMs: p.lastEndMs, deadlineMs: p.deadlineMs, auto: !!p.auto })) : [];
      const planAlert = settings.planAlert && typeof settings.planAlert === 'object' ? { enabled: settings.planAlert.enabled !== false, leadMin: [15, 30, 60].includes(settings.planAlert.leadMin) ? settings.planAlert.leadMin : 30 } : undefined;
      await saveSubscriber({ sub: subscription, settings: { hasEV: !!settings.hasEV, routine: settings.routine, profile: settings.profile, alerts: settings.alerts !== false, blockAlert: settings.blockAlert, weekly: !!settings.weekly, planAlert, plans },
        createdAt: prev?.createdAt ?? new Date().toISOString(), lastSent: prev?.lastSent, lastBlockSent: prev?.lastBlockSent, lastWeeklySent: prev?.lastWeeklySent, planSent: prev?.planSent });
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
});
