# Deploy en dagelijkse run

Technische achtergrond. Wat te doen als het misgaat staat in [draaiboek.md](draaiboek.md) (D31).


## Vercel Functions (sinds 14 sep): planner en kenteken server-side

`app/api/plan.ts` (POST: uren, kwartieren, nu, deadline, behoefte, profiel → plan) en `app/api/car.ts` (GET `?kenteken=` → merk, model, bouwjaar, verbruik, actieradius, accu-schatting) draaien als Vercel Functions in hetzelfde project; de logica staat in `app/api/_lib/` en komt niet in de app-bundel. Hobby-plan: 1 miljoen aanroepen en 4 CPU-uur per maand gratis, ruim voldoende. De SPA-rewrite in `vercel.json` sluit `/api/` uit. Lokaal testen zonder Vercel: `npx tsx` met een mock request (zie sessie 14 sep); de statische `http.server`-preview heeft geen `/api`, dus daar werken plannen en kenteken niet.

## Pushmeldingen (sinds 14 sep)

Web push via de service worker (`app/public/sw.js`), abonnees als privé-JSON in Vercel Blob (`subs/<sha256(endpoint)>.json`, zonder kenteken/merk/model), versturen met `web-push` (VAPID). Endpoints: `api/push/subscribe` (POST aanmelden of instellingen bijwerken, DELETE afmelden) en `api/push/send` (POST met `Authorization: Bearer PUSH_SECRET`; haalt `/forecast.json` van de eigen deploy, weigert met 409 als die ouder is dan 3 uur, `?force=1` omzeilt de dagcheck). De app stuurt bij elke wijziging van routine/profiel de instellingen opnieuw (`syncPush`), zodat het bericht altijd de actuele routine volgt. De 14:53-run van `daily.yml` wacht 4 minuten op de Vercel-deploy en roept `send` aan (retry op 409); handmatig via Run workflow met `send_push`.

Bericht: met routine en EV het laadplan voor de eerstvolgende routine-deadline plus "zet je autotimer op HH:MM"; zonder routine het goedkoopste en duurste 3-uursvenster van morgen in de prijs van de gekozen leverancier. Eén melding per abonnee per dag (`lastSent`).

Eenmalige inrichting: Vercel → Storage → Create Blob store (koppelt `BLOB_READ_WRITE_TOKEN` automatisch); Vercel env vars `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `PUSH_SECRET` (sleutels staan lokaal in `~/Documents/GitHub/energy-app/.env.push`, niet in git); GitHub secret `PUSH_SECRET` met dezelfde waarde. iOS: alleen als de PWA op het beginscherm staat (iOS 16.4+).

## Vangnet voor late runs (sinds 16 sep)

GitHub voert cron-runs onder load uren te laat uit; op 15 sep liep de 05:00 UTC-run om 09:57 en de 12:45 UTC-run om 17:17, en op 16 sep was de 05:07 UTC-run om 06:50 nog niet gestart. De tijden in `daily.yml` staan daarom op oneven minuten, en `app/api/cron/refresh.ts` is het vangnet: een Vercel-cron (`crons` in `app/vercel.json`, elke dag 14:00 UTC, op het Hobby-plan maximaal een keer per dag en met tot 59 minuten speling) haalt de live `forecast.json` op en start `Daily forecast` via de GitHub API zodra `meta.generated_at` ouder is dan 6 uur of `meta.anchor_day` niet de dag van morgen is. Pushmeldingen blijven daarbij uit; die horen bij de eigen 12:53-run.

Env vars in Vercel: `CRON_SECRET` (Vercel stuurt die automatisch mee als `Authorization: Bearer`; zonder deze variabele is de route onbeschermd) en `GH_WORKFLOW_TOKEN`, een fine-grained token op mwassenburg/energy-app met alleen `Actions: read and write`. Handmatig testen: `curl -s -H "Authorization: Bearer $CRON_SECRET" https://wattnu.vercel.app/api/cron/refresh`.

## Planner via cron-job.org (sinds 7 okt)

Analyse 17 sep tot 6 okt: GitHub startte de geplande runs mediaan 3,3 tot 5,3 uur te laat (uitschieters tot 8 uur); de run zelf duurt 6 tot 8 minuten. Een workflow_dispatch start wel binnen seconden. Daarom is cron-job.org nu de planner; die roept `app/api/cron/refresh` aan met `Authorization: Bearer CRONJOB_ORG_SECRET` (eigen Vercel env var, Sensitive; de Vercel-cron blijft `CRON_SECRET` gebruiken):

| Job | Tijdzone in cron-job.org | Tijd | URL |
|---|---|---|---|
| Weer ochtend | Europe/Amsterdam | 06:30 | `/api/cron/refresh?slot=weather` |
| Prijzen | Europe/Amsterdam | 13:10 | `/api/cron/refresh?slot=prices` |
| Herkansing prijzen | Europe/Amsterdam | 14:10 | `/api/cron/refresh?slot=prices` |
| Weer avond | Europe/Amsterdam | 18:30 | `/api/cron/refresh?slot=weather` |

Waarom deze tijden: het model haalt weer op bij Open-Meteo zonder models-parameter (best_match), en dat is voor NL ICON-gebaseerd (DWD), niet ECMWF. ICON 00z staat rond 03:50 UTC online, 12z rond 15:50 UTC. 06:30 en 18:30 NL geven 40 minuten marge in de zomertijd en 1 uur 40 in de wintertijd. EPEX volgt de NL-klok (streeftijd uitslag 12:42). Alle jobs staan op Europe/Amsterdam. Elke run schrijft in `model/data/weather_runs_log.csv` welke modelruns Open-Meteo op dat moment had; blijkt de marge ruim, dan kan het naar 06:00 en 18:00. (Eerste opzet 7 okt stond op ECMWF-tijden 07:45 en 19:45 UTC; 8 okt aangepast.)

`slot=weather` start altijd (behalve binnen 30 minuten na een vorige run), `slot=prices` alleen als `anchor_day` nog niet morgen is. Zonder slot (de Vercel-cron van 14:00 UTC) blijft het oude vangnet: starten als de forecast ouder is dan 6 uur of morgen ontbreekt.

De crons in `daily.yml` (06:15, 12:23 en 18:15 UTC) zijn reserve; de stap "Reserve nodig?" stopt de run als cron-job.org dat moment al heeft afgehandeld.

Pushmeldingen gaan uit in de run waarin `anchor_day` voor het eerst naar morgen springt (normaal de run van 13:10), niet meer aan een vaste cron. `send.ts` stuurt maximaal één melding per abonnee per dag.
