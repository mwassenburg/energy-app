# Draaiboek WattNu

D31. Wat te doen als het misgaat, en wie waar bij kan. Bedoeld voor Mattijs én Joris: als Mattijs
onbereikbaar is moet Joris hiermee alleen verder kunnen.

De technische achtergrond van de dagelijkse run en de deploy staat in
[deploy-en-dagelijkse-run.md](deploy-en-dagelijkse-run.md); dit bestand gaat over ingrijpen.

---

## 1. Wie heeft waar toegang (bij te werken door Mattijs)

| Dienst | Waarvoor | Eigenaar | Joris erbij? |
|---|---|---|---|
| GitHub `mwassenburg/energy-app` | code, dagelijkse run, secrets | Mattijs | **nog te doen**: Joris als collaborator met write |
| Vercel-project `energy-app` | hosting, API-routes, env vars, Blob-store | Mattijs | **kan niet op Hobby**: teamleden vragen Pro. Eerst een besluit: Pro nemen, of accepteren dat alleen Mattijs erbij kan |
| cron-job.org | de vier aanroepen van `/api/cron/refresh` | Mattijs | **nog te doen**: inloggegevens delen (1Password of een gedeeld account) |
| ntfy.sh topic (`ALERT_NTFY_TOPIC`) | meldingen bij storing | geen account nodig | **nog te doen**: Joris abonneren in de ntfy-app |
| Zaptec | laadpaal van Joris | Joris | Mattijs via `ZAPTEC_*` op Vercel |

Deze vijf regels zijn het punt van D31 waar Mattijs zelf iets moet doen; de rest van dit draaiboek
kan daar niet op wachten. Zet de datum erbij zodra het geregeld is.

### Omgevingsvariabelen op Vercel

| Variabele | Waarvoor | Zonder deze variabele |
|---|---|---|
| `DEVICE_TOKEN_SECRET` | ondertekent het anonieme apparaattoken (D21) en de sessie van /intern (D19) | de app blijft werken (alleen een rate limit per IP), maar **/intern kan niemand meer in**. `PUSH_SECRET` en `CRON_SECRET` dienen als terugval, dus zolang die bestaan werkt /intern ook. Zet hem alsnog: een eigen sleutel hoort niet aan de pushsleutel te hangen |
| `INTERN_CODE_SHA256` | sha256 van de toegangscode van /intern (kleine letters, zonder witruimte) | dan geldt de code die in `api/_lib/token.ts` staat |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | pushmeldingen | geen meldingen (500 op `api/push/*`) |
| `PUSH_SECRET` | `api/push/send`, `api/cron/backup-subs` | de workflow kan geen meldingen sturen of back-uppen |
| `CRON_SECRET` | Vercel-cron naar `api/cron/refresh` | de vangnet-cron is onbeschermd |
| `CRONJOB_ORG_SECRET` | cron-job.org naar `api/cron/refresh` en `api/push/block` | de planner komt er niet in (401) |
| `GH_WORKFLOW_TOKEN` | start `Daily forecast` via de GitHub API | geen enkele run start meer op tijd |
| `ALERT_NTFY_TOPIC` | meldingen bij storing en fouten (D29) | alles wordt alleen gelogd |
| `ZAPTEC_USERNAME`, `ZAPTEC_PASSWORD`, `ZAPTEC_CHARGER_ID` | laadpaal op /intern | 503 op `api/zaptec` |
| `BLOB_READ_WRITE_TOKEN` | Vercel Blob; niet meer in gebruik sinds de prijscache naar Redis ging (D41). Kan weg zodra die wijziging live staat | niets |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis via de Vercel-integratie: pushabonnees (D39) en de prijscache van de terugblik (D41) | geen meldingen, en `/api/terugblik` haalt per koude instantie een jaar prijzen op (time-out) |

GitHub-secrets: `PUSH_SECRET` (zelfde waarde als op Vercel), `ENTSOE_TOKEN`, `NED_API_KEY`,
`ALERT_NTFY_TOPIC` (zelfde waarde als op Vercel) en `VERCEL_DEPLOY_HOOK_URL` (tweede kans als Vercel
een forecast-commit mist; zonder dit secret faalt de run dan meteen, zie 3.9).

### Een sleutel vervangen

1. Nieuwe waarde maken bij de leverancier (of `openssl rand -base64 32` voor een eigen sleutel).
2. Vercel → Project → Settings → Environment Variables → waarde vervangen (Production **en** Preview).
3. Hangt er een GitHub-secret aan dezelfde waarde (`PUSH_SECRET`), die ook bijwerken.
4. **Opnieuw deployen**: een gewijzigde env var geldt pas na een nieuwe deploy.
5. Staat de oude waarde ooit in git of in een chat, dan is wijzigen de oplossing, niet verwijderen:
   de git-historie houdt hem (zie D17).

Na het wijzigen van `INTERN_CODE_SHA256` of `DEVICE_TOKEN_SECRET` zijn alle openstaande
/intern-sessies meteen ongeldig; opnieuw inloggen is genoeg.

---

## 2. Hoe je ziet dat er iets mis is

Alles hieronder komt vanzelf binnen; je hoeft nergens te gaan kijken. Dat is met opzet: de storingen
van november 2026 waren geen van alle zichtbaar in een foutmelding, ze waren zichtbaar in iets dat
uitbleef (D42). Een route die niets meer doet geeft geen fout, en een cron-job die uitstaat ook niet.

| Signaal | Waar |
|---|---|
| GitHub-mail "Daily forecast failed" | de modelrun faalde; log in de Actions-tab |
| ntfy: "prijzen van morgen ontbreken" | `api/cron/refresh` zag om 14:00 nog geen prijzen van morgen |
| ntfy: "voorspelling niet gepubliceerd" | de uitkomstcontrole van D28 keurde de voorspelling af |
| ntfy: "fout in api/…" | een API-route of de app gaf een fout (D29) |
| ntfy: "fout in app: Rejected" met `wrsParams` in de stack | waarschijnlijk Googlebot, geen storing; sinds #28 zou dit niet meer moeten komen (D29) |
| Sitecheck faalt (Actions) en ntfy: "sitecheck <oordeel>" | wat bezoekers zien is oud, kapot of mist morgen. Sinds D42 meet de Sitecheck ook `/api/terugblik`: `route_kapot` als die geen 200 geeft, `route_traag` boven 25 seconden (dan werkt de prijscache niet en komt de time-out eraan) |
| ntfy: "blokmeldingen staan stil" | `api/push/block` is meer dan twee uur niet afgerond, terwijl hij elk kwartier hoort te draaien. Bijna altijd de job in cron-job.org die zichzelf heeft uitgezet (D42). Zie 3.5 punt 7 |
| GitHub-mail "Daily forecast failed" bij de stap **Deploy bevestigen**, en ntfy: "deploy niet live" | de forecast is gepusht, maar Vercel zette hem ook na de Deploy Hook niet live. Zie 3.9 |
| ntfy: "fout in api/_lib/pricecache" | de prijscache in Redis kan niet gelezen of geschreven worden (D41, D42) |
| ntfy: "takken zonder pull request" (maandag) | er staat werk op een tak dat nergens voorligt. Niet per se een storing, wel de manier waarop de prijscache tien dagen stuk bleef terwijl de reparatie al geschreven was (D41). Beoordeel per tak: PR openen, of de tak weggooien |
| /intern → Bronbewaking en Gezondheid | welke controle van de laatste run faalde |

---

### Controles die de voorspelling niet tegenhouden (sinds 4 dec 2026)

Sommige controles in `model/out/health.json` stoppen de run niet: `prices_quarters` (kwartierarchief),
`wattwanneer_snapshot` (dagelijkse snapshot van hun voorspelling), `ned_snapshot` en `track`. Tot 4 december
vielen die stil uit: `ok` bleef true. De snapshot van WattWanneer mislukte zo acht dagen (hun bestand geeft sinds
27 november een foutbericht met een verwijzing naar een API en voorwaarden; ophalen vraagt eerst een besluit) en het kwartierarchief liep sinds 23 november niet meer bij (bestand zonder kolomnaam). Het daarna nog zichtbare gat van 21 november (96 kwartieren; energy-charts null, ENTSO-E leverde niets) is op 11 december gevuld uit de publieke kwartier-API van EnergyZero, die sindsdien ook terugval is voor kwartierprijzen.

Nu staan falende controles van dit type in `health.json` onder `warnings`, en gaat er bij de middagrun één
melding per dag naar het ntfy-kanaal met de titel "Modelrun: controle faalt". `ok` blijft true, want de
voorspelling is wel gepubliceerd. `entsoe` en `price_source` geven geen melding (optioneel of informatief).

Sinds 11 december 2026 vraagt de run niets meer op bij WattWanneer (`track.py`): hun voorwaarden verbieden ophalen,
opslaan en automatisch vergelijken zonder schriftelijke toestemming. De controle `wattwanneer_snapshot` meldt dan
"uit: geen toestemming" en geeft geen waarschuwing. De schakelaar is `SOURCES["wattwanneer"]["enabled"]` in
`competitors.py`; die gaat pas aan als er schriftelijke toestemming is.

## 3. Per storing

### 3.1 De prijzen komen niet binnen

Zo te zien: ntfy-melding na 14:00, `anchor_day` is niet de dag van morgen, /intern zegt
"NOG NIET BINNEN".

1. Kijk op /intern → Bronbewaking welke bron de laatste run gebruikte.
2. Start de run met de hand: GitHub → Actions → **Daily forecast** → Run workflow, slot `prices`.
3. Blijft het hangen, kijk of de bron zelf plat ligt:
   `curl -s 'https://api.energy-charts.info/price?bzn=NL' | head -c 300`
4. Energy-charts plat: de run valt zelf terug op ENTSO-E en EnergyZero (D6, D9). Gebeurt dat niet,
   dan staat er een gat in de reeks en faalt `prices_complete` — zie 3.2.
5. Laatste redmiddel: niets doen. De vorige voorspelling blijft staan en de app zegt zelf
   "⚠ Verouderd" zodra die ouder is dan 26 uur.

### 3.2 `prices_complete` faalt (gat in de prijsreeks)

Dit is het incident van 10 oktober 2026: energy-charts leverde een dag twee dagen te laat, en de
voorspellingen voor 13 tot 15 oktober zakten ~10 ct onderuit (D9).

1. De run schrijft met opzet **geen** nieuwe forecast; dat is goed.
2. `fill_price_gaps` probeert het gat uit EnergyZero en ENTSO-E te vullen. Lukt dat niet, wacht dan
   een run af: de bron levert vaak een dag later alsnog.
3. Blijft het gat, dan handmatig in `model/`:
   `python -m wattmodel.data` (of een run met `ENTSOE_TOKEN` gezet, dan komt ENTSO-E erbij).

### 3.3 De voorspelling is afgekeurd (D28)

ntfy: "voorspelling niet gepubliceerd", met de reden erbij.

1. De vorige forecast.json blijft staan; de app toont dus nog iets kloppends. Geen haast.
2. Lees de reden. "wijkt extreem af" betekent bijna altijd een probleem in de input (zie 3.2) of
   een kapot model, niet een rare week.
3. Is de reden onterecht (het is echt zo'n week), start de run dan met `WATT_SANITY=off`:
   GitHub → Actions → Daily forecast → Run workflow kan dat niet rechtstreeks, dus lokaal:
   `cd model && WATT_SANITY=off python -m wattmodel.forecast`, en de uitkomst committen zoals de
   workflow dat doet (zie 3.6).
4. Kwam het door een echte fout, repareer die en voeg een test toe in `model/tests/` (D22).

### 3.4 De app ligt plat of toont niets

1. Kijk eerst of de homepage leeft: `curl -sI https://wattnu.vercel.app/ | head -1`.
2. Dan de voorspelling (sinds D18/D21 achter een apparaattoken):
   ```
   t=$(curl -s -X POST https://wattnu.vercel.app/api/token | python3 -c 'import json,sys;print(json.load(sys.stdin)["token"] or "")')
   curl -s -H "Authorization: Bearer $t" https://wattnu.vercel.app/api/forecast | head -c 200
   ```
3. 401 op `/api/forecast`: `DEVICE_TOKEN_SECRET` staat niet (meer) goed, of de deploy is half.
4. 429: het rate limit slaat toe. Dat hoort bij veel verkeer van één IP; wacht een minuut.
5. Vercel → Deployments: is de laatste deploy mislukt, zet dan de vorige terug met **Rollback**.
   Dat is de snelste reparatie en kan altijd.
6. Vercel → Logs filtert op de functie die faalt; fouten staan er met `[fout]` ervoor (D29).

### 3.5 Niemand krijgt meldingen

1. `curl -s -X POST -H "Authorization: Bearer $PUSH_SECRET" https://wattnu.vercel.app/api/push/send`
   geeft terug hoeveel abonnees er zijn en wat er verstuurd is.
2. `409 forecast not fresh yet`: de deploy met de nieuwe forecast is nog niet live. Wacht, of
   `?force=1` om de dagcheck te omzeilen.
3. `total: 0`: de abonnees in Redis zijn weg. Meestal lost het zich vanzelf op: de app meldt het
   abonnement bij elke keer openen opnieuw aan. Anders de laatste back-up terugzetten (D32): GitHub →
   Actions → **Back-up pushabonnees** → de laatste geslaagde run → Artifacts → `subs-<datum>`. Daarin
   staat `subs.json`; elk item uit `subs` hoort als veld in de Redis-hash `subs` (veld = de eerste 32
   tekens van sha256(endpoint), waarde = het item als JSON). Artifacts blijven 90 dagen staan, dus er
   zijn altijd zo'n twaalf back-ups. Wie terugzet, moet bij de GitHub-repo kunnen (zie 1).
4. HTTP 500 met `Redis niet gekoppeld`: de Upstash-integratie of de `KV_REST_API_*` env vars ontbreken.
5. Limieten (D39): Blob Hobby geeft 2.000 advanced operations (put, list) per maand; daarboven gaat
   de hele store op slot tot de volgende periode. Daarom staan abonnees in Redis en niet meer in Blob, en
   staan de back-ups als artifact in GitHub: zo raak je bij een vergrendelde of verloren store niet ook
   de back-up kwijt.
6. `VAPID keys missing`: de env vars staan niet op Vercel.
7. **Alleen de dagelijkse melding komt aan, de rest niet.** De blokmelding, het weekbericht van
   zondagavond en het seintje kort voor een laadplan komen niet uit `api/push/send` maar uit
   `api/push/block`, en die wordt elke 15 minuten aangeroepen door cron-job.org. Kijk daar eerst of de
   job **WattNu push blok** nog op actief staat: cron-job.org zet een job na herhaalde fouten zelf uit,
   en dan blijft de route gezond terwijl er niemand meer aanklopt. Dat gebeurde op 1 november, toen de
   Blob-limiet de route 500 liet geven; op 9 november is de job weer aangezet en draait hij normaal.
   Weer aanzetten en in HISTORY kijken of de eerste aanroep 200 geeft. Sinds D42 hoef je hier niet
   zelf op te komen: blijft `api/push/block` meer dan twee uur stil, dan meldt het vangnet dat.

### 3.6 Een vorige voorspelling terugzetten

De forecast staat in git, dus terugzetten is een commit:

```
git log --oneline --grep '^Forecast' -- app/assets/forecast.json | head
git checkout <commit> -- app/assets/forecast.json app/assets/forecast-intern.json model/out/forecast.json model/out/forecast-intern.json
git commit -m "Forecast terug naar <commit>"
git push
```

Vercel bouwt automatisch opnieuw; na een paar minuten serveert `/api/forecast` die versie.

### 3.7 Een run met de hand starten

* Normaal: GitHub → Actions → **Daily forecast** → Run workflow. Kies `slot`: `weather`, `prices`
  of `manual`. `send_push` alleen aanzetten als je de dagelijkse melding wilt forceren.
* Via de API-route (zoals cron-job.org het doet):
  `curl -s -H "Authorization: Bearer $CRONJOB_ORG_SECRET" 'https://wattnu.vercel.app/api/cron/refresh?slot=prices'`
* Lokaal, als GitHub dwarsligt: `cd model && pip install -e . && python -m wattmodel.forecast`,
  daarna `cp out/forecast.json out/forecast-intern.json out/records.json ../app/assets/` en committen.

### 3.8 Een sleutel is uitgelekt

1. Direct wijzigen bij de bron (zie "Een sleutel vervangen" hierboven). Verwijderen uit git is
   **niet** genoeg: de historie houdt hem.
2. Zaptec: het wachtwoord wijzigen moet Joris doen (hij is eigenaar van de laadpaal).
3. Daarna: staat de sleutel in een bestand in de repo, haal dat bestand eruit en zet het patroon in
   `.gitignore` (zie D17).


### 3.9 De deploy komt niet live (Vercel mist een commit)

Het incident van 22 november 2026: de Git-koppeling van Vercel miste forecast-commit `78bbb16`
volledig. Er kwam geen deploy, ook geen mislukte, dus ook geen mail; het viel pas op in de Sitecheck
(`deploy_achter`). De oplossing was toen een lege commit op main.

**Wat de run nu zelf doet.** Na de push wacht `daily.yml` in de stap **Deploy bevestigen** tot de
live `generated_at` (via `/api/token` en `/api/forecast`, net als de Sitecheck) gelijk is aan wat hij
net pushte. Hij kijkt elke 20 seconden, hooguit 10 minuten. Komt de deploy niet:

1. roept hij de Vercel Deploy Hook aan (`VERCEL_DEPLOY_HOOK_URL`) en wacht nog eens 10 minuten;
2. lukt het dan nog niet, of is er geen hook ingesteld, dan faalt de run met ntfy "WattNu: deploy
   niet live" (via `ALERT_NTFY_TOPIC`). De pushmeldingen gaan dan niet uit: die zouden over een oude
   voorspelling gaan.

Een run die geen nieuwe forecast schreef (bijvoorbeeld afgekeurd door D28) verandert de live versie
niet en is meteen klaar. De helper is `.github/scripts/live_forecast.py`; de tests staan in
`model/tests/test_live_forecast.py`.

De Sitecheck wacht op dezelfde manier (hooguit 10 minuten) voordat hij oordeelt, in plaats van een
vaste 3 minuten. Een trage deploy geeft dus geen vals `deploy_achter` meer. Bij een handmatige start
of de cron, met een laatste Forecast-commit ouder dan 20 minuten, wacht hij niet: dan valt er niets
meer te verwachten.

**De Deploy Hook instellen (eenmalig, Mattijs).**

1. Vercel → Project `energy-app` → Settings → Git → **Deploy Hooks**. Naam `github-daily`, branch
   `main`, **Create Hook**. Kopieer de URL. Die URL is zelf de sleutel: wie hem heeft kan deploys
   starten, dus niet in git of een chat zetten.
2. GitHub → Settings → Secrets and variables → Actions → **New repository secret**, naam
   `VERCEL_DEPLOY_HOOK_URL`, waarde de URL.
3. Uitgelekt: de hook in Vercel verwijderen, een nieuwe maken en het secret bijwerken.

Zolang het secret ontbreekt meldt de stap dat in de log en faalt hij na de eerste 10 minuten, met
ntfy. Dat is met opzet: een gemiste deploy moet opvallen.

**Kreeg je de melding toch:**

1. Vercel → Deployments: staat de commit er, en is hij mislukt? Lees de bouwlog. Mislukte deploys
   laten de vorige live; Rollback is niet nodig.
2. Staat hij er niet: Redeploy van de laatste deploy op main, of een lege commit:
   `git commit --allow-empty -m "Redeploy: Vercel miste <commit>" && git push`.
3. Controleer met `python3 .github/scripts/live_forecast.py get` of de nieuwe `generated_at` live is.
4. De pushmeldingen van die dag zijn niet verstuurd: Actions → Daily forecast → Run workflow met
   `send_push` aan, of `curl` zoals in 3.5 punt 1.
---

## 4. Terugkerende controles

| Wanneer | Wat |
|---|---|
| dagelijks (automatisch) | sitecheck na elke forecast-run; faalt hij, dan komt er een mail |
| wekelijks (automatisch) | back-up van de pushabonnees (`backup-subs.yml`), leveranciersopslagen (`suppliers.yml`), Dependabot |
| bij elke push naar main | de tests; staan ze rood, dan komt er een ntfy-melding (zie "`main` beschermen") |
| maandelijks (met de hand) | Vercel → Usage: blijven functieaanroepen en bandbreedte binnen het Hobby-plan? |
| maandelijks (met de hand) | Vercel → Firewall: staan er pieken van één IP op `/api/terugblik`, `/api/car` of `/api/forecast`? Zie hieronder bij "Misbruik van een route" |
| geblokkeerd | `main` beschermen kan niet op dit plan, zie hieronder. Openstaand besluit (D22) |

### `main` beschermen: kan niet op dit plan (D22)

Het sluitstuk van D22 was: een rode test mag niet live kunnen. Dat kan hier niet. `energy-app` is een
**private repo op het gratis GitHub-plan**, en dan zijn zowel rulesets als klassieke branch
protection uitgeschakeld. Gecontroleerd op 24 okt, beide endpoints geven hetzelfde antwoord:

```
$ gh api repos/mwassenburg/energy-app/rulesets
Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)

$ gh api repos/mwassenburg/energy-app/branches/main/protection
Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)
```

Twee wegen om het alsnog te krijgen, allebei een besluit en geen handeling:

1. **GitHub Pro** op het account van Mattijs. Dan werkt het klikpad dat hieronder stond.
2. **De repo openbaar maken.** Dan is het gratis, maar dan ligt ook het model open, en dat is precies
   wat D21 juist probeerde te beschermen. Niet doen zonder dat opnieuw te wegen.

**Wat er wel is, en wat dat waard is.** `tests.yml` draait sinds 24 okt op elke push naar main en op
elke pull request, zonder paths-filter. Faalt er een test op main, dan stuurt de job "Melden als main
rood staat" een ntfy-melding naar hetzelfde kanaal als de bronbewaking, met wat er stuk is, welke
commit het was en een link naar de run. Dat is *detectie*, geen *preventie*: de commit staat dan al
op main en Vercel heeft hem al uitgerold. De terugweg is Vercel → Deployments → Rollback (zie 3.4),
en daarna de fout repareren.

Die melding hangt aan het GitHub-secret `ALERT_NTFY_TOPIC` (Settings → Secrets and variables →
Actions → New repository secret), met dezelfde waarde als de Vercel-variabele. Ontbreekt hij, dan
schrijft de job alleen een waarschuwing in de log en faalt verder niets.

**De meldketen toetsen zonder iets stuk te maken.** Actions → Tests → Run workflow, met
**proefmelding** aan. De tests draaien dan gewoon en main blijft groen, maar je krijgt wel een
melding met de titel "WattNu: proefmelding (er is niets stuk)". Doe dit na het wijzigen van het
topic of van het secret; anders merk je pas dat de ketting stuk is op het moment dat je hem nodig
hebt.

Komt Pro er, dan geldt het oorspronkelijke plan, en let dan op deze twee dingen:

* **De forecast-bot pusht rechtstreeks naar main.** `daily.yml` commit de nieuwe forecast en doet
  `git push` (stap "Commit refreshed data and forecast", met de ingebouwde `GITHUB_TOKEN`). Een
  beschermde branch met verplichte status checks weigert een push waarvan de checks nog niet
  gedraaid zijn, en dat kunnen ze niet, want ze draaien pás na de push. Zonder bypass voor
  `github-actions[bot]` ligt het model elke dag stil.
* **"Require a pull request before merging" niet aanzetten**, want dat breekt die push ook mét een
  bypass op de checks. Verplichte checks: `Model (pytest)` en `App (tsc en unit-tests)`.

En test het daarna meteen, tussen twee geplande runs in (06:30, 13:10, 14:10 en 18:30): Actions →
Daily forecast → Run workflow, slot `manual`, en kijk of de stap "Commit refreshed data and
forecast" slaagt. Zo niet: ruleset op **Disabled**, één klik terug. Een beschermde main is minder
waard dan een draaiend model.

### Misbruik van een route (D30, D32)

Op het Hobby-plan is er **geen uitgavenlimiet en ook geen onverwachte rekening**: Spend Management
is een functie van Pro. Hobby heeft vaste limieten die je niet kunt overschrijden met geld, maar
wel met gebruik — loop je ze vol, dan knijpt of pauzeert Vercel het project. Het risico is dus niet
een rekening, maar dat de app eruit ligt. (Eerdere versie van dit draaiboek zei "stel een
uitgavenlimiet in"; dat kan op Hobby niet.)

Wat er wél is:

1. De rate limits en caches uit D30 zijn de eigenlijke maatregel: `/api/terugblik` haalt de
   jaarprijzen nog één keer per dag op in plaats van per aanroep, `/api/car` cachet kentekens, en
   elke route heeft een plafond per apparaat of IP.
2. Vercel → Usage laat zien hoe vol de maand zit. Vercel mailt zelf als je een limiet nadert.
3. Vercel → Firewall heeft een Attack Challenge Mode, ook op Hobby (gecontroleerd 24 okt).
   **Zet hem alleen aan als er echt een aanval is, en zet hem daarna meteen weer uit.** Hij daagt
   álle verkeer uit behalve geverifieerde bots, en dat zijn onze eigen aanroepers niet. Gemeten op
   24 okt met Attack Mode aan: de homepage gaf 429 met een challenge-pagina en `/forecast.json` en
   `/api/cron/refresh` gaven 403. Wat er dan stilvalt:
   - cron-job.org haalt `/api/cron/refresh` niet meer, dus de prijzenrun van 13:10 start niet
     (de reserve-cron in `daily.yml` draait wel door, die leest de ankerdag uit de repo);
   - cron-job.org haalt `/api/push/block` niet meer: geen seintje voor het laadplan, geen blokmelding,
     geen weekbericht;
   - de stap "Pushmeldingen" in `daily.yml` krijgt 403 en laat de job falen;
   - `sitecheck.yml` meldt de site als onbereikbaar;
   - testers krijgen een challenge-pagina, en in de PWA kan een fetch gewoon mislukken.

   Een aanval afslaan zonder dit: zet een Firewall-regel op het pad en het IP-bereik dat misbruikt
   wordt, in plaats van op al het verkeer.
4. cron-job.org draait hier op het gratis plan; daar valt niets te limiteren. Controleer alleen dat
   het account daar niet op een betaald plan staat.

Blijft een route misbruikt worden, dan is de volgende stap gedeelde opslag voor het rate limit
(Upstash of Vercel KV), zodat het plafond echt per apparaat geldt in plaats van per instantie.

---

## 5. Hosting-instellingen die bij de code horen

`app/vercel.json` kent geen commentaar (Vercel valideert het bestand tegen een schema), dus hier wat
de keuzes daar betekenen:

* **buildCommand** kopieert alleen `records.json` naar `dist/`. `forecast.json` gaat er met opzet
  *niet* in: die komt uit `/api/forecast` (D18, D21). `forecast-intern.json` komt nergens in `dist/`
  en zit alleen in de functiebundel.
* **Content-Security-Policy** staat `'unsafe-inline'` toe voor scripts en stijlen. De webexport van
  Expo zet inline stijlen en een inline opstartscript (de service-worker-registratie) in
  `index.html`; nonces kan een statische export niet zetten. `connect-src` noemt alleen wat de app
  echt aanroept: onze eigen API, Open-Meteo (zonverwachting), PDOK (postcode opzoeken) en Vercel
  Analytics. Voeg je een bron toe aan de app, dan hoort hij hier ook bij, anders blokkeert de
  browser hem stil.
* **crons** heeft op het Hobby-plan maar ruimte voor een dagelijkse aanroep; die is voor
  `api/cron/refresh`. De kwartierlijkse aanroep (`api/push/block`) en de wekelijkse back-up staan
  daarom bij cron-job.org en in GitHub Actions.
* **rewrites** houden de URL's los terwijl er minder functies zijn. Het Hobby-plan staat hooguit
  twaalf Serverless Functions per deploy toe, en met losse bestanden per route zaten we daarboven
  (de deploy faalt dan bij "Deploying outputs", zonder bouwfout). Daarom:

  | URL | Functie |
  |---|---|
  | `/api/intern/login`, `/api/intern/forecast` | `api/intern.ts` (`?action=`) |
  | `/api/token`, `/api/report` | `api/client.ts` (`?do=`) |
  | `/api/cron/backup-subs` | `api/cron/refresh.ts` (`?job=`) |

  Voeg je een route toe, tel dan eerst:
  `find app/api -name '*.ts' -not -path '*/_lib/*' | wc -l` moet onder de 12 blijven.

---

## 6. Waar wat staat

```
model/src/wattmodel/      het voorspelmodel
  forecast.py             de dagelijkse run; splitst openbaar en intern (D18), keurt de uitkomst (D28)
  sanity.py               de uitkomstcontrole van D28
  data.py                 prijzen en weer ophalen, gaten vullen (D9)
model/out/                wat de run oplevert (in git, dus terug te zetten)
model/tests/              regressietests (D22)

app/src/                  de app (Expo web)
app/api/                  Vercel Functions (hooguit 12, zie 5)
  _lib/token.ts           apparaattoken en /intern-sessie (D19, D21)
  _lib/ratelimit.ts       rate limit per apparaat of IP (D20, D30)
  _lib/report.ts          foutmeldingen naar log en ntfy (D29)
  _lib/backup.ts          pushabonnees voor de back-up (D32)
  forecast.ts             de voorspelling voor de app (D21)
  intern.ts               inloggen en de interne cijfers (D18, D19)
  client.ts               apparaattoken uitgeven en crashes ontvangen (D21, D29)
app/assets/
  forecast.json           openbaar, via /api/forecast
  forecast-intern.json    niet openbaar, via /api/intern/forecast
app/tests/                unit-tests (npm test)

.github/workflows/
  daily.yml               de dagelijkse run
  tests.yml               model- en app-tests
  sitecheck.yml           wat bezoekers echt zien
  suppliers.yml           leveranciersopslagen
  backup-subs.yml         back-up pushabonnees, artifact 90 dagen (D32)
```
