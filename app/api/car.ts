import type { VercelRequest, VercelResponse } from '@vercel/node';
import { lookupPlate } from './_lib/rdw';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const k = String(req.query.kenteken ?? '');
  if (!/^[A-Za-z0-9-]{6,8}$/.test(k)) return res.status(400).json({ error: 'Een Nederlands kenteken heeft 6 tekens.' });
  try {
    const info = await lookupPlate(k);
    res.setHeader('Cache-Control', 'public, max-age=86400'); // voertuiggegevens veranderen zelden
    return res.status(200).json(info);
  } catch (e: any) {
    const msg: string = e?.message ?? 'Ophalen mislukt.';
    const status = /niet gevonden|6 tekens/.test(msg) ? 404 : 502;
    return res.status(status).json({ error: status === 502 ? 'RDW is nu niet bereikbaar. Probeer het later of vul de velden zelf in.' : msg });
  }
}
