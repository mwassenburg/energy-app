# Stroomprijs (site)

Statische SEO-site: de stroomprijs per kWh per dynamische energieleverancier, nu, per uur en de komende 7 dagen.
Opzet en vormgeving naar het model van gevoelstemperatuur.com, met leveranciers op de plek van steden.

```
python app/stroomprijs/build.py                             # schrijft app/dist/stroomprijs (in .gitignore)
python app/stroomprijs/build.py --now 2026-11-22T15:00:00+01:00   # bouwen alsof het dat moment is
```

Live op https://wattnu.vercel.app/stroomprijs/ ; Vercel bouwt de site mee met de app (`app/vercel.json`).

Bronnen: `app/assets/forecast.json` (EPEX + voorspelling) en `app/src/suppliers.json` (opslag, vaste kosten).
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

Nog te doen: eigen domeinnaam (dan `BASE_URL` en `PREFIX` in build.py aanpassen).
