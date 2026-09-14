# Energy App — fase 1: model nagebouwd en gebacktest

Datum: 14 september 2026

## Wat er staat

Repo `energy-app` met drie delen:

- `model/` (Python): dataloaders (EPEX NL via energy-charts.info, ERA5 en weersverwachting via Open-Meteo, feestdagen NL/DE/BE/FR), feature-pipeline, één HistGradientBoosting-model per dag vooruit (1 t/m 7) met recency-weighting, zelflerende bias-correctie per uur × dagtype, eerlijke rolling backtest, records, en een dagelijkse run die `out/forecast.json` schrijft.
- `api/` (FastAPI): `/v1/forecast`, `/v1/summary`, `/v1/cheapest-hours`, `/v1/history`. Zelfde vorm als WattWanneer, dus later Home Assistant-compatibel.
- `app/` (Expo, TypeScript): één codebase voor web (PWA) en iOS/Android. Tabs: Week, Vandaag, Morgen, Per dag, Meer (records, trefzekerheid, FAQ). Beurs/All-in schakelaar met leverancierskeuze, laadvenster 1u t/m 24u.

## Wat WattWanneer doet (van hun Over-pagina)

HistGradientBoosting op 10 jaar EPEX, dagelijks hertraind met recency-weighting. Features: Open-Meteo weer plus deltas, zonnestand, kalender sin/cos, feestdagen NL/DE/BE/FR, lags 1u/24u/168u, rolling stats. Dag 3–7: vorm uit 3-weeks uurprofiel × niveau uit weer-fundamentals-model. Daarna bias-correctie per uur × (werkdag / weekend+feestdag) op 7-daagse fout en een guard na extreme prijsdagen. Hun gepubliceerde lat: MAE 2,2–2,9 ct, ~90% binnen 5 ct, 85–89% richting, 43–54% bullseye 3u-venster, <1u naast optimaal.

## Backtest (eerlijk, 1 juni t/m 6 september 2026, 98 dagen)

Per dag "gedaan alsof het 13:30 is": prijzen bekend t/m morgen, weer uit de gearchiveerde Open-Meteo-run van die dag (lead = horizon+1 dagen), model elke 4 weken hertraind (WattWanneer traint dagelijks; dat is dus een conservatieve meting).

| dag vooruit | MAE | binnen 5 ct | richting | bullseye 3u | afstand venster |
|---|---|---|---|---|---|
| +1 | 2,0 ct | 93,8% | 85,8% | 52% | 0,55 u |
| +2 | 2,2 ct | 92,3% | 84,3% | 53% | 0,58 u |
| +3 | 2,4 ct | 90,1% | 85,0% | 47% | 0,72 u |
| +4 | 2,7 ct | 87,3% | 85,8% | 44% | 0,65 u |
| +5 | 2,9 ct | 83,4% | 84,3% | 42% | 0,68 u |
| +6 | 2,9 ct | 82,1% | 85,5% | 44% | 0,65 u |
| +7 | 3,0 ct | 81,6% | 85,1% | 45% | 0,65 u |

Naïeve referenties voor dag +1: "zelfde uur vorige week" geeft MAE 3,4 ct en 37% bullseye; "zelfde uur eergisteren" 4,1 ct en 44%.

Conclusie: dag +1 t/m +3 zit op of boven het niveau dat WattWanneer publiceert; dag +4 t/m +7 zit op hun niveau (2,3–2,9 ct) zonder dat we hun aparte fundamentals-model al hebben. Het venster juni bevat de recordweek (24 juni, €0,80), en daar houdt het model stand (MAE juni 2,2 ct).

Bias-laag: levert ~0,1 ct MAE-winst en gemengd resultaat op bullseye. Aan laten staan (goedkoop, vangt regimewisselingen), maar het is niet de hefboom.

Records uit onze eigen data kloppen exact met die van WattWanneer (-€0,50 op 2 juli 2023 13:00; €0,87 op 12 december 2024 17:00; -€0,50 op 1 mei 2026; €0,80 op 24 juni 2026). Bewijs dat de databron identiek is.

## Waar de winst zit (fase 3)

1. Dag +4 t/m +7: apart niveau-model op dagbasis (weer + gasprijs TTF) en vorm uit recent profiel, zoals WattWanneer sinds juli doet. Verwachte winst 0,3–0,5 ct.
2. Dagelijks hertrainen in plaats van maandelijks (gratis winst, is alleen compute).
3. Kwantielmodellen (5%/95%) voor een echt confidence-interval in plaats van vaste band.
4. Post-spike guard: na een extreme dag zwaarder leunen op het recente profiel.
5. Weerensemble: meerdere Open-Meteo-modellen (ICON, GFS, ECMWF) middelen voor dag 4+.

## Praktisch

- Open-Meteo's archief-API blokkeert het gedeelde cloud-IP; de downloaders `model/data/fetch_weather.py` en `fetch_prev_runs.py` draaien vanaf een laptop. De forecast-API zelf werkt wel vanuit de cloud.
- Dagelijkse run: `python -m wattmodel.forecast` na 13:30 (na EPEX-publicatie). Kandidaat: GitHub Actions cron, artefact `forecast.json` naar een static host; API kan dan zelfs weg.
- App-werknaam "WattNu"; API-URL via `EXPO_PUBLIC_API_URL`, zonder API valt de app terug op de gebundelde snapshot.

## Experiment 14 sep: gas- en CO2-prijs als niveau-voorspellers (`fuels.py`, `use_fuels`)

Idee (Joris): de marginale gascentrale zet de prijs, dus TTF-gas, EUA-CO2 (en kolen) als features. Bronnen: yfinance TTF=F (ICE Endex, sinds 2017) en CO2.L (WisdomTree Carbon ETC als EUA-proxy, sinds 2021); kolen (API2) heeft geen gratis dagelijkse reeks meer en is in NL zelden prijszettend. Features op ankerdag −2 (geen lookahead): ttf, eua, gas_cost = ttf/0,55 + eua×0,37, ttf_chg7, ttf_rel30.

Zelfde backtest (1 jun–6 sep 2026, 98 dagen, hertrainen per 28 dagen). TTF liep in die periode op van 41 naar 82 EUR/MWh.

| | MAE dag 1 | MAE dag 4–7 | bias dag 1–4 | MAE dag 4–7 september |
|---|---|---|---|---|
| basis | 1,97 ct | 2,92 ct | −0,2 tot −0,6 ct | 4,47 ct |
| met fuels | 1,94 ct | 3,00 ct | ±0 | 3,84 ct |

Conclusie: de systematische onderschatting verdwijnt en in de gasrally van september wordt dag 4–7 duidelijk beter, maar in juni–augustus juist slechter; netto geen winst. De anker-dagstatistieken (gemiddelde prijs laatste 7 dagen) dragen het prijsniveau al. Staat uit (`use_fuels=False`), code blijft als optie; opnieuw beoordelen na de winter, als er meer regimewisselingen in de data zitten.
