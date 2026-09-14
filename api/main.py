"""Minimal read API over model/out/forecast.json (WattWanneer-compatible shape)."""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

OUT = Path(__file__).resolve().parents[1] / "model" / "out"
app = FastAPI(title="Energy App API", version="0.1")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET"], allow_headers=["*"])

# 2026 NL tariff components (EUR/kWh, excl. VAT). Supplier markups are typical published values.
ENERGY_TAX = 0.0916
_SUP = json.loads((Path(__file__).resolve().parents[1] / "app" / "src" / "suppliers.json").read_text())["suppliers"]
SUPPLIERS = {k: v["markup"] for k, v in _SUP.items()}
VAT = 1.21


def _load() -> dict:
    p = OUT / "forecast.json"
    if not p.exists():
        raise HTTPException(503, "no forecast yet; run the model")
    return json.loads(p.read_text())


def all_in(price: float, supplier: str) -> float:
    return round((price + SUPPLIERS.get(supplier, SUPPLIERS["generic"]) + ENERGY_TAX) * VAT, 5)


@app.get("/v1/forecast")
def forecast(supplier: str | None = None):
    d = _load()
    if supplier:
        for h in d["hours"]:
            h["price_all_in"] = all_in(h["price"], supplier)
    return d


@app.get("/v1/summary")
def summary():
    d = _load()
    now = pd.Timestamp.now(tz="Europe/Amsterdam").floor("h")
    cur = next((h for h in d["hours"] if pd.Timestamp(h["time"]) == now), None)
    return {"now": cur, "week_mean": d["week_mean"], "windows": d["windows"], "days": d["days"], "meta": d["meta"]}


@app.get("/v1/cheapest-hours")
def cheapest(hours: int = Query(3, ge=1, le=24), date: str | None = None):
    d = _load()
    s = pd.Series({pd.Timestamp(h["time"]): h["price"] for h in d["hours"]}).sort_index()
    if date:
        s = s[s.index.date == pd.Timestamp(date).date()]
    roll = s.rolling(hours).mean().shift(-(hours - 1)).dropna()
    if roll.empty:
        raise HTTPException(404, "not enough hours")
    start = roll.idxmin()
    return {"hours": hours, "start": start.isoformat(), "end": (start + pd.Timedelta(hours=hours)).isoformat(), "mean_price": round(float(roll[start]), 4)}


@app.get("/v1/history")
def history():
    p = OUT / "forecast_history.parquet"
    if not p.exists():
        return {"rows": []}
    h = pd.read_parquet(p).reset_index()
    h["time"] = h["time"].dt.tz_convert("Europe/Amsterdam").astype(str)
    return {"rows": h.tail(24 * 14).to_dict(orient="records")}
