
## Vercel Functions (sinds 14 sep): planner en kenteken server-side

`app/api/plan.ts` (POST: uren, kwartieren, nu, deadline, behoefte, profiel → plan) en `app/api/car.ts` (GET `?kenteken=` → merk, model, bouwjaar, verbruik, actieradius, accu-schatting) draaien als Vercel Functions in hetzelfde project; de logica staat in `app/api/_lib/` en komt niet in de app-bundel. Hobby-plan: 1 miljoen aanroepen en 4 CPU-uur per maand gratis, ruim voldoende. De SPA-rewrite in `vercel.json` sluit `/api/` uit. Lokaal testen zonder Vercel: `npx tsx` met een mock request (zie sessie 14 sep); de statische `http.server`-preview heeft geen `/api`, dus daar werken plannen en kenteken niet.
