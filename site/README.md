# Stroomprijs (site)

Statische SEO-site: de stroomprijs per kWh per dynamische energieleverancier, nu, per uur en de komende 7 dagen.
Opzet en vormgeving naar het model van gevoelstemperatuur.com, met leveranciers op de plek van steden.

```
python site/build.py                      # schrijft site/dist (in .gitignore)
python site/build.py --now 2026-11-22T15:00   # bouwen alsof het dat moment is
```

Bronnen: `model/out/forecast.json` (EPEX + voorspelling) en `app/src/suppliers.json` (opslag, vaste kosten).
Geen dependencies buiten de standaardbibliotheek. `static/live.js` schuift 'nu' tussen builds door naar het juiste uur.

| gevoelstemperatuur.com | Stroomprijs |
|---|---|
| `/tilburg` (stad) | `/tibber` (leverancier) |
| Voelt als −3°C, Vriezend | Nu per kWh €0,356, Zeer duur |
| Omstandigheden | Tarief (beursprijs, opslag, belasting, vaste kosten, afrekening) |
| `/vandaag`, `/morgen` warmste eerst | goedkoopste leverancier eerst |
| `/verwachting` piek per stad | laagste prijs per leverancier in 7 dagen, en wanneer |
| `/kaart` | vervalt (geen geografie) |
| `/berekenen` comfortschaal | prijscalculator + prijsschaal |

Nog te doen: domeinnaam (`BASE_URL` in build.py), deploy (Vercel-project met `site/dist` als output),
en een stap in `.github/workflows/daily.yml` die na elke forecast-run opnieuw bouwt en deployt.
