# Werkregels voor Claude in energy-app

Deze regels gelden voor iedereen die met Claude in deze repo werkt. Ze komen van Mattijs (eigenaar).

## Altijd

1. **Lees eerst het Modelrapport.** Google Drive, map Stroomsignaal, document "Modelrapport" (hoofdtekst, nu v3.8) plus de losse documenten "Modelrapport aanvulling 3.x" in dezelfde map. Dat is de leidende modeldocumentatie. Staat iets in de code anders dan in het rapport, meld het in plaats van een van beide stil aan te passen.
2. **Werk het Modelrapport bij na elke wijziging aan het model.** Kun je het document in Drive niet bewerken (de koppeling mag meestal alleen eigen documenten wijzigen), zet dan een nieuwe versie neer en meld welke versie vervangen moet worden. Niets zelf weggooien.
3. **Toets elke modelwijziging aan de afwijking vóór en na, en meld beide.** Per horizon (D-1, D-2, ...), in ct/kWh, met de periode waarover gemeten is. Geen afwijking gemeten betekent: niet klaar.
4. **Vraag toestemming voordat je code pusht of een PR opent.** Laat eerst zien wat er verandert.
5. **Bouw nieuwe ideeën als schaduwkolom.** Nieuwe modelvarianten draaien eerst mee in de schaduw, zonder publicatie. Naar main en naar de gepubliceerde voorspelling alleen na akkoord van Mattijs.

## Waar wat zit

- `model/`: het voorspelmodel (Python, pakket `wattmodel`). Pipeline: `data.py` → `features.py` → `model.py` → `bias.py` → `forecast.py`. Zie `model/README.md`.
- Schaduw: `model/src/wattmodel/hybride.py` rekent bij elke run de varianten uit en bewaart ze in `model/data/hybride_schaduw.parquet` (wordt niet gepubliceerd). Nieuwe variant = nieuwe kolom daar, met een eigen schakelaar `WATT_SCHADUW_...`. `python -m wattmodel.hybride` toont de afwijking per variant.
- `model/experiments/`: backtests achter de aanvullingen van het Modelrapport.
- `model/tests/`: tests, draaien met `pip install -e model pytest && python -m pytest -q model/tests`. Moeten groen zijn voor een PR.
- `app/`: de app (Expo, TypeScript), met een eigen `app/CLAUDE.md`.
- `.github/workflows/`: dagelijkse run, dashboard en tests. Commits als "Dashboard build/snapshot/check" komen van die workflows.
- `docs/`: draaiboek, routines en eerdere resultaten.
