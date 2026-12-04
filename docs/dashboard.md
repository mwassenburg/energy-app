# Dashboard

Het dashboard is een Claude-artefact ("Stroomsignaal dashboard"). De data komt uit deze repo. Het
model zelf is er niet voor gewijzigd: alles hieronder leest alleen wat de dagelijkse run al wegschrijft.

## Wat waar staat

| Onderdeel | Bestand |
| --- | --- |
| Snapshot van concurrenten, lezers per bron, controle | `model/src/wattmodel/competitors.py` |
| Export voor het dashboard en de meldingen | `model/src/wattmodel/dashboard.py` |
| Planning | `.github/workflows/dashboard.yml`, gestart via `app/api/cron/refresh?job=dashboard` |
| Ruwe snapshots, één bestand per partij per dag | `model/data/competitors/<partij>/<datum>.json` |
| Logboek van de pogingen | `model/data/competitors/_log/<datum>.json` |
| Wat het dashboard leest | `model/out/dashboard/model_uur.csv`, `concurrenten_uur.csv`, `status.json` |
| Bouwstenen, brandstof en merit order (grafiek 3, 4 en 5) | `model/src/wattmodel/bouwstenen.py`, uitvoer `bouwstenen_uur.csv`, `brandstof_dag.csv`, `merit.json` |
| Laatst bekende brandstofkoersen (vangnet als de bron weigert) | `model/data/brandstof_dag.csv` |

## Afspraken

- Prijzen zijn kale EPEX day-ahead prijzen voor Nederland in ct/kWh.
- D-n is de voorspelling die n dagen vooruit is gemaakt (dag +n in het modelrapport). Voor ons model
  komt die uit de run van 13:10 (slot `middag`). Voor concurrenten uit de snapshot van 14:00 op
  dezelfde dag: de dag na de snapshot is de veiling en telt niet, de dag daarna is D-1.
- Een ontbrekende waarde is een lege cel en in de grafiek een gat. Er wordt niets opgevuld.
- Kwartierprijzen worden per uur gemiddeld; een uur telt alleen mee als alle vier kwartieren er zijn.
- Gecorrigeerde en ongecorrigeerde prijzen staan in aparte kolommen (`<partij>_ongecorrigeerd`).
- De eerste geslaagde snapshot van de dag blijft staan. De herkansing van 14:30 overschrijft niets.

## Concurrenten: wat mag (nagelezen op 4 december 2026)

| Partij | Status | Voorwaarde |
| --- | --- | --- |
| Jeroen.nl | aan, via de openbare MCP-server | Bewaren om te toetsen mag zolang het privé blijft. Publiceren, delen of commercieel gebruik vraagt schriftelijke toestemming. |
| Stroomvoorspeller | aan | Vrij te gebruiken met bronvermelding (CC BY 4.0). |
| EpexPredictor | aan | Openbare dienst, "fair use is expected". |
| Stroomprijsvoorspeller | aan | Vrij met vermelding; niet vaker ophalen dan nodig. |
| WattWanneer | uit | Ophalen, opslaan en automatisch vergelijken is verboden zonder schriftelijke toestemming. |
| markvis.nl | uit | Zonder donateurssleutel alleen t/m morgen. Zeven dagen vraagt een sleutel na donatie. |

Een partij aanzetten: `enabled` op `True` in `SOURCES`, met een `fetch` en een `parse`, en een
fixture met een echt antwoord in `model/tests/fixtures/competitors/`.

## Meldingen

Alle meldingen staan bovenaan het dashboard en gaan via ntfy naar het kanaal uit `ALERT_NTFY_TOPIC`.
Elke melding gaat één keer uit (`model/out/dashboard/sent.json`).

1. **Logging concurrenten** (stap `check`, 14:30): per partij als de snapshot ontbreekt, onleesbaar is
   (nieuw formaat), leeg is, onvolledig is, of gelijk aan die van gisteren.
2. **Grote modelfout** (elke `build`): uren in de laatste 48 uur waarin D-1 of D-2 meer dan 10 ct/kWh
   naast de werkelijke prijs zat, met voorspelde en werkelijke prijs en de Duitse residuele last.
3. **Verouderde data**: de run van 13:10 ontbreekt of de werkelijke prijzen lopen achter (stap `check`);
   de workflow Dashboard heeft niet gedraaid (vangnet in `api/cron/refresh`, Vercel-cron); en het
   dashboard zelf toont een balk als zijn bestanden ouder zijn dan 26 uur.

## Eenmalig instellen

1. Twee jobs in cron-job.org, met dezelfde `Authorization`-header als de bestaande jobs:
   - 14:00 Europe/Amsterdam: `https://wattnu.vercel.app/api/cron/refresh?job=dashboard&stap=snapshot`
   - 14:30 Europe/Amsterdam: `https://wattnu.vercel.app/api/cron/refresh?job=dashboard&stap=check`
2. Het secret `ALERT_NTFY_TOPIC` bestaat al in GitHub; `dashboard.yml` geeft het door.
3. Het artefact krijgt zijn bestanden van een geplande Claude-taak die `model/out/dashboard/` van
   `main` leest. Workflows draaien alleen vanaf `main`: tot de branch is samengevoegd gebeurt er niets vanzelf.

## Met de hand

```bash
cd model && python -m wattmodel.dashboard snapshot
```

```bash
cd model && python -m wattmodel.dashboard check
```

## De pagina

De broncode van de dashboardpagina staat in `dashboard/index.html`. Het artefact krijgt die tekst als
pagina, met zes bijgevoegde bestanden als bron: `model_uur.csv`, `concurrenten_uur.csv`, `status.json`,
`bouwstenen_uur.csv`, `brandstof_dag.csv` en `merit.json`. Het script voor grafiek 3, 4 en 5 staat in
`dashboard/bouwstenen.js`.

## Grafiek 3, 4 en 5: bronnen en aannames (nagelezen op 4 december 2026)

Het model gebruikt niets hiervan als invoer. Wat geen bron heeft blijft leeg, en elke waarde draagt de
soort: `meting`, `externe verwachting` of `geschat`.

| Reeks | Bron | Soort | Kanttekening |
| --- | --- | --- | --- |
| NL vraag, wind, zon, gas | NED, de snapshot die de modelrun al ophaalt | externe verwachting | Ongeveer 7 dagen vooruit |
| NL kern, kolen, overig | energy-charts `public_power`, gemiddelde per uur van de dag over de laatste week | geschat | Geen verwachting bij de bron |
| NL WKK | Geen | leeg | Zit in gas |
| NL interconnectie | Sluitpost: vraag min alle aanbodreeksen | geschat | Alleen waar vraag en alle reeksen bestaan |
| DE vraag, wind, zon tot en met morgen | ENTSO-E day-ahead | externe verwachting | Verder vooruit publiceert niemand gratis |
| DE wind en zon daarna | Eigen schatting op het weer van Open-Meteo | geschat | Residuele last gemiddeld ongeveer 4 GW ernaast (november 2026, met gemeten weer) |
| DE vraag daarna | Zelfde uur van de week, gemiddelde van twee weken | geschat | |
| TTF | Yahoo `TTF=F`, frontmaand | slotkoers | Gebruiksvoorwaarden van Yahoo zijn een grijs gebied; de bron weigert soms (429) |
| EUA | Yahoo `CO2.L`, een ETC die de EUA volgt | slotkoers | Benadering, geen officiële koers |
| Kolen | Geen | leeg | De merit order rekent met een aanname die op de pagina staat |
| Opgesteld vermogen NL | energy-charts `installed_power` | meting | Per jaar |

energy-charts heeft geen weekverwachting: `public_power_forecast` loopt tot morgen en geeft voor Nederland
geen wind en zon. Faalt een bron, dan komt er een melding "Bron niet ververst" in `status.json` en blijft
dat deel leeg of op de laatst bekende waarde.

Merit order: kosten gas = (TTF / rendement + EUA x 0,202 / rendement) / 10 in ct/kWh; kolen op dezelfde
manier met 6,98 MWh per ton en 0,341 ton CO2 per MWh. Rendementen, beschikbaarheid en de kolenprijs zijn
aannames en staan als invoervelden op de pagina. Beschikbaarheid is geen gemeten uitval. De schaarstecurve
(`CURVE` in `bouwstenen.py`) is de geijkte curve uit hoofdstuk 3: analyse achteraf, geen modelvoorspelling.
