# Learnings uit het juli-prototype "EV Laadplanner" (5 juli 2026)

Bron: twee chats ("EV Dynamic Price Charging Planner", council-hardened prompt) en de code (FastAPI, SQLite, één HTML, EnergyZero 15-min prijzen, providers.json).

## Kernverschil met WattNu/WattWanneer

WattWanneer en WattNu zijn **prijsvoorspellers** ("wanneer is het goedkoop"). Het juli-prototype was een **beslisser** ("laad zoveel, klaar om 07:00, dit zijn je vensters, dit bespaar je"). Dat is precies het gat dat WattWanneer alleen via de betaalde API (/v1/charge-plan) vult en niet in de UI. Het is de hefboom om beter te worden dan WattWanneer: voorspelling én beslissing in één gratis app.

## Wat overgenomen wordt (prioriteit)

1. **Laadplan als hoofdtabblad.** Invoer in mensentaal: "Vol om 07:00" / "Vanavond 23:00" / anders, accu-nu-slider, Vol / 80% / km / kWh (geavanceerd). Uitvoer: groot bedrag "€ x bespaard", tijdlijn nu → deadline met vensters, lijst van vensters. Optimizer: greedy op prijs onder constant vermogen is optimaal voor één lading; naïef = direct laden vanaf plug-in.
2. **Besparingsledger met realisatielus.** Elk plan wordt gelogd; achteraf "geladen ja/nee"; teller "bespaard" permanent bovenin. Gescheiden planned/realised kolommen.
3. **Onzekerheid zichtbaar in de beslissing.** Exact (EPEX) vs voorspeld (model) in de vensters, en een asymmetrische regel: verkies een bevestigd venster boven een voorspeld venster tenzij de verwachte winst de onzekerheidsband ruim overtreft.
4. **Auto- en contractprofiel eenmalig.** Accu kWh, verbruik kWh/100 km, laadvermogen, aansluiting (3x25A = 17,3 kW), leverancier, zonnepanelen. Daarna onzichtbaar.
5. **Providerconfig data-gedreven**, inclusief vaste maandkosten, facturering per uur of kwartier (Tibber en ANWB kwartier, NextEnergy en Frank uur) en terugleverregeling. Nieuwe leverancier = één JSON-regel.
6. **Dagplan als primaire output.** Pushmelding of dagelijkse kaart "vanavond 02:00 tot 05:00, prik hem in voor het slapen". Het dashboard is secundair.
7. **Zonnepanelen-toggle met 2027-schakelaar.** Salderen stopt 1 januari 2027; daarna telt de spread import/teruglevering en kan de goedkoopste leverancier omslaan. Nu registratief, per 2027 actief.
8. **15-minuten natief opslaan, per uur tonen.** De markt is sinds oktober 2025 kwartierbasis; de meeste contracten factureren per uur. Intern kwartier bewaren maakt Tibber/ANWB-kwartierplanning later triviaal.

## Wat níet overgenomen wordt (fouten in het prototype)

- **Energiebelasting dubbel belast.** Het prototype nam €0,1108 (dat is al inclusief btw) en deed daar nog eens 21% over. Correct: €0,0916 ex btw, dan ×1,21. WattNu rekent al goed; dit blijft een valkuil bij elke tariefwijziging op 1 januari.
- **Onbekende uren "zelfde kwartier gisteren".** Zwakke schatting; WattNu heeft een echt model. Vervangen door de voorspelling met band.
- **Lokaal en per apparaat** (SQLite op de laptop). WattNu draait statisch; het profiel en de ledger horen in de browser (localStorage) of later in een lichte backend, niet op een privéserver.
- **Geen horizon** voorbij morgen; geen live meting. WattNu heeft beide al.

## Model-ideeën uit het juli-plan, getoetst aan wat we nu weten

- Residual load (vraag minus wind minus zon) als kernfeature: getest via ENTSO-E day-ahead prognoses, geen winst, omdat die prognoses maar tot morgen reiken. Voor dag 2 t/m 7 blijft het weer de bron.
- TTF-gas als niveau-anker: nog niet ingebouwd, kandidaat voor het dag 4 t/m 7 niveau-model.
- Duitse koppeling: al in het model via Duitse weerlocaties (wind noord, zon zuid).
- Ensemble-weer voor fysieke onzekerheidsbanden: nog niet; nu vaste band per horizon. Kandidaat.
- Negatieve prijzen als apart regime: nog niet; de app kleurt ze wel blauw.
