
## Vercel Functions (sinds 14 sep): planner en kenteken server-side

`app/api/plan.ts` (POST: uren, kwartieren, nu, deadline, behoefte, profiel → plan) en `app/api/car.ts` (GET `?kenteken=` → merk, model, bouwjaar, verbruik, actieradius, accu-schatting) draaien als Vercel Functions in hetzelfde project; de logica staat in `app/api/_lib/` en komt niet in de app-bundel. Hobby-plan: 1 miljoen aanroepen en 4 CPU-uur per maand gratis, ruim voldoende. De SPA-rewrite in `vercel.json` sluit `/api/` uit. Lokaal testen zonder Vercel: `npx tsx` met een mock request (zie sessie 14 sep); de statische `http.server`-preview heeft geen `/api`, dus daar werken plannen en kenteken niet.

## Pushmeldingen (sinds 14 sep)

Web push via de service worker (`app/public/sw.js`), abonnees als privé-JSON in Vercel Blob (`subs/<sha256(endpoint)>.json`, zonder kenteken/merk/model), versturen met `web-push` (VAPID). Endpoints: `api/push/subscribe` (POST aanmelden of instellingen bijwerken, DELETE afmelden) en `api/push/send` (POST met `Authorization: Bearer PUSH_SECRET`; haalt `/forecast.json` van de eigen deploy, weigert met 409 als die ouder is dan 3 uur, `?force=1` omzeilt de dagcheck). De app stuurt bij elke wijziging van routine/profiel de instellingen opnieuw (`syncPush`), zodat het bericht altijd de actuele routine volgt. De 14:53-run van `daily.yml` wacht 4 minuten op de Vercel-deploy en roept `send` aan (retry op 409); handmatig via Run workflow met `send_push`.

Bericht: met routine en EV het laadplan voor de eerstvolgende routine-deadline plus "zet je autotimer op HH:MM"; zonder routine het goedkoopste en duurste 3-uursvenster van morgen in de prijs van de gekozen leverancier. Eén melding per abonnee per dag (`lastSent`).

Eenmalige inrichting: Vercel → Storage → Create Blob store (koppelt `BLOB_READ_WRITE_TOKEN` automatisch); Vercel env vars `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `PUSH_SECRET` (sleutels staan lokaal in `~/Documents/GitHub/energy-app/.env.push`, niet in git); GitHub secret `PUSH_SECRET` met dezelfde waarde. iOS: alleen als de PWA op het beginscherm staat (iOS 16.4+).
