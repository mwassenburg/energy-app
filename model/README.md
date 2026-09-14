# wattmodel

Reverse-engineered rebuild of the WattWanneer forecast model, from their public model description.

```
pip install -e .
python -m wattmodel.forecast                       # daily run -> out/forecast.json
python -m wattmodel.backtest 2026-06-01 2026-09-06 # honest rolling backtest
```

Data (all key-less): EPEX NL from energy-charts.info, ERA5 + forecasts from Open-Meteo, holidays via `holidays`.
Note: the Open-Meteo archive rate-limits shared cloud IPs; `data/fetch_weather.py` and `data/fetch_prev_runs.py`
are standalone downloaders you can run from a laptop.

Pipeline: `data.py` (loaders/cache) -> `features.py` (calendar, sun position, weather, anchor-day lags) ->
`model.py` (one HGB per horizon 1..7, recency-weighted) -> `bias.py` (7-day per-hour/daytype correction) ->
`forecast.py` (JSON for API/app). `metrics.py` implements the four WattWanneer track-record metrics.

ENTSO-E (optional): put your Transparency Platform token in `model/.env` as `ENTSOE_TOKEN=...` (see `.env.example`).
It is then used as fallback price source and `entsoe.load_fundamentals()` gives day-ahead load/wind/solar forecasts
for NL and DE. As model features they measured no gain (same finding as WattWanneer), so `use_fundamentals` is off by default.
