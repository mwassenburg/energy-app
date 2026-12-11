# wattmodel

Reverse-engineered rebuild of the WattWanneer forecast model, from their public model description.

```
pip install -e .
python -m wattmodel.forecast                       # daily run -> out/forecast.json
python -m wattmodel.backtest 2026-06-01 2026-10-13 --every 14 --write-metrics  # honest rolling backtest
```

Backtest needs the archived Open-Meteo runs (`data/prev_runs_2026.parquet`, not in git). From a laptop:
`python data/fetch_prev_runs.py data 2026-10-01 2026-10-31` writes `data/prev_runs_<start>_<end>.csv.gz`;
`backtest.load_prev_runs()` merges every csv.gz next to the parquet. The run prints the summary per horizon,
the naive baselines ("zelfde uur vorige week") and the breakdown per month, hour and weather type (`analysis.py`);
`--write-metrics` refreshes `out/metrics.json`, which `forecast.py` ships to the app as `accuracy` (backlog 15).
The live history (`out/forecast_history.parquet`) keeps one row per hour, horizon and run slot (ochtend,
middag, avond) so morning and afternoon runs can be compared (`track.by_slot`, backlog D10).

Data (all key-less): EPEX NL from energy-charts.info, ERA5 + forecasts from Open-Meteo, holidays via `holidays`.
Note: the Open-Meteo archive rate-limits shared cloud IPs; `data/fetch_weather.py` and `data/fetch_prev_runs.py`
are standalone downloaders you can run from a laptop.

Pipeline: `data.py` (loaders/cache) -> `features.py` (calendar, sun position, weather, anchor-day lags) ->
`model.py` (one HGB per horizon 1..7, recency-weighted) -> `bias.py` (7-day per-hour/daytype correction; off since 10 Dec 2026, `WATT_BIAS=on` turns it back on) ->
`forecast.py` (JSON for API/app). `metrics.py` implements the four WattWanneer track-record metrics.

ENTSO-E (optional): put your Transparency Platform token in `model/.env` as `ENTSOE_TOKEN=...` (see `.env.example`).
It is then used as fallback price source and `entsoe.load_fundamentals()` gives day-ahead load/wind/solar forecasts
for NL and DE. As model features they measured no gain (same finding as WattWanneer), so `use_fundamentals` is off by default.

Hybride in de schaduw (sinds 10 dec 2026): `hybride.py` rekent bij elke run een hybride voorspelling uit (boommodel
gemiddeld met een schaarstecurve op de geschatte Duitse residuele last maal de gaskostprijs) en bewaart die in
`data/hybride_schaduw.parquet`. Die wordt niet gepubliceerd. `python -m wattmodel.hybride` toont de afwijking per
variant; `WATT_SCHADUW=0` zet de schaduwrun uit, `WATT_SCHADUW_BOOM=0` slaat het tweede boommodel over.
De backtest erachter staat in `experiments/hybride_stap_a.py`, `_b.py` en `_c.py` (Modelrapport aanvulling 3.7).
Sinds het voorstel voor aanvulling 3.14 ook `hybride18_buren`: curve18 met een opslag voor de residuele last van
Frankrijk, België, Nederland en Oostenrijk (Energy-Charts, `data/buren_ec.parquet`; weer op `data.LOCATIONS_BUREN`),
alleen onder de knik. `WATT_SCHADUW_BUREN=0` zet die kolommen uit. Backtest: `experiments/buren_onder_knik.py`.
Sinds 11 dec 2026 ook `curve18_nl` en `hybride18_nl`: curve18 met een opslag op de Nederlandse residuele last uit
NED (vraag min wind en zon, `ned.residual_load_now`), alleen onder de knik (`hybride.fit_opslag`, `apply_opslag`).
Uit met `WATT_SCHADUW_NL=0`; backtest in `experiments/nl_ned.py` (Modelrapport aanvulling 3.15).
