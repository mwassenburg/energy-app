"""Live track record: our stored forecasts vs the EPEX prices that came in since,
side by side with WattWanneer.

Two comparisons:
  1. Self-reported: their public /public/accuracy.json (last 7 days) next to our
     own 7-day metrics for horizon 1, using the same four metrics.
  2. Apples to apples: every run we snapshot their /public/week_forecast.json.
     A snapshot made on day D contains day-ahead prices for D+1 and model
     forecasts for D+2..D+7, so their "D+1+k" equals our horizon k with the same
     information set. Both are scored with metrics.score against actual prices.
Writes out/track.json.

Sinds 11 december 2026 vraagt deze module niets meer op bij WattWanneer: hun voorwaarden verbieden
ophalen, opslaan en automatisch vergelijken zonder schriftelijke toestemming (zie competitors.py).
De schakelaar is competitors.SOURCES["wattwanneer"]["enabled"]; zolang die uit staat gaat er geen
aanvraag naar wattwanneer.nl. De snapshots tot en met 26 november blijven staan.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
from pathlib import Path

import pandas as pd
import requests

from . import competitors, metrics
from .bias import latest_runs
from .data import DATA_DIR

log = logging.getLogger(__name__)
OUT = Path(__file__).resolve().parents[2] / "out"
WW_DIR = DATA_DIR / "wattwanneer"
TZ = "Europe/Amsterdam"
UA = {"User-Agent": "wattnu-track/1.0 (+https://wattnu.vercel.app)"}


def _round(d: dict) -> dict:
    return {k: (round(v, 4) if isinstance(v, float) else v) for k, v in d.items()}


# Runs whose price series missed a whole day (D9): the lag features were NaN and the forecasts
# collapsed by ~10 ct. Since 15 Oct the history carries prices_complete per row; these are the
# anchor days from before that, found in the git history of prices_nl.parquet.
REGULAR_SLOTS = ("ochtend", "middag", "avond")
GAP_ANCHORS = {"2026-09-14", "2026-09-15", "2026-09-16", "2026-09-17", "2026-10-11", "2026-10-12"}


def ours(prices: pd.Series, history_path: Path = OUT / "forecast_history.parquet", days: int = 7, clean: bool = False) -> dict:
    out = {"days": days, "by_horizon": {}, "n_hours": 0, "headline": None}
    if not history_path.exists():
        return out
    h = latest_runs(pd.read_parquet(history_path))
    if clean:
        h = h[~h["anchor_day"].isin(GAP_ANCHORS)]
        if "prices_complete" in h:
            h = h[h["prices_complete"].fillna(True).astype(bool)]
    h["actual"] = prices.reindex(h.index).values
    h = h.dropna(subset=["actual"])
    h = h[h.index > prices.index.max() - pd.Timedelta(days=days)]
    for k, g in h.groupby("horizon"):
        s = metrics.score(g["forecast"], g["actual"])
        if s:
            out["by_horizon"][str(int(k))] = _round(s)
    out["headline"] = out["by_horizon"].get("1")
    out["n_hours"] = int(out["headline"]["n_hours"]) if out["headline"] else 0
    return out


def by_slot(prices: pd.Series, history_path: Path = OUT / "forecast_history.parquet", days: int = 30) -> dict:
    """D10: does the morning run (fresh weather) beat the afternoon run (fresh prices) on the same
    target hours? Per slot and horizon: MAE and bullseye_1h, only on hours that every slot forecast."""
    out = {"days": days, "slots": {}, "note": "zelfde doeluren voor alle slots; alleen rijen met een slot (sinds okt 2026)"}
    if not history_path.exists():
        return out
    h = pd.read_parquet(history_path)
    if "slot" not in h:
        return out
    h = h.dropna(subset=["slot"])
    h = h[h["slot"].isin(REGULAR_SLOTS)]   # een losse reserverun zou de gemeenschappelijke uren leeg maken
    h = h[~h["anchor_day"].isin(GAP_ANCHORS)]
    if "prices_complete" in h:
        h = h[h["prices_complete"].fillna(True).astype(bool)]
    h["actual"] = prices.reindex(h.index).values
    h = h.dropna(subset=["actual"])
    h = h[h.index > prices.index.max() - pd.Timedelta(days=days)]
    if h.empty:
        return out
    slots = sorted(h["slot"].unique())
    for k, g in h.groupby("horizon"):
        # common support: (time) present for every slot
        counts = g.reset_index().groupby("time")["slot"].nunique()
        common = counts[counts == len(slots)].index
        gg = g[g.index.isin(common)]
        if len(gg) < 24 * 3:
            continue
        for slot, gs in gg.groupby("slot"):
            s_ = metrics.score(gs["forecast"], gs["actual"])
            if s_:
                out["slots"].setdefault(slot, {})[str(int(k))] = {m: round(s_[m], 4) for m in ("mae", "bias", "bullseye", "bullseye_1h", "n_hours")}
    return out


def ww_rows(payload) -> list[dict]:
    """De uurrijen uit week_forecast.json: een lijst, of een object met de lijst onder een sleutel.
    Sinds 27 nov 2026 geeft WattWanneer op dit adres geen voorspelling meer maar een foutbericht
    (sleutels api, error, fout, gratis, home_assistant, uitleg, voorwaarden): de toegang loopt nu
    via een API met voorwaarden. Dat is een besluit, geen bug; tot dan meldt deze functie de
    sleutels, zodat de bewaking laat zien wat er terugkwam."""
    def is_rows(v):
        return isinstance(v, list) and len(v) > 0 and isinstance(v[0], dict) and "datetime" in v[0]
    if is_rows(payload):
        return payload
    if isinstance(payload, dict):
        for v in payload.values():
            if is_rows(v):
                return v
        for v in payload.values():
            if isinstance(v, dict):
                for w in v.values():
                    if is_rows(w):
                        return w
        raise ValueError(f"geen uurrijen gevonden; sleutels: {sorted(payload)[:12]}")
    raise ValueError(f"onverwacht formaat: {type(payload).__name__}")


def slim_rows(rows: list[dict]) -> list[dict]:
    """Wat we per uur bewaren. p = hun gecorrigeerde prijs (zoals altijd, zodat oude en nieuwe
    snapshots vergelijkbaar blijven), p_raw = de ongecorrigeerde prijs die zij zelf publiceren
    en scoren."""
    out = []
    for r in rows:
        raw = r.get("predicted_price_eur_kwh", r.get("price_eur_kwh"))
        out.append({"t": r["datetime"], "p": r.get("corrected_price_eur_kwh", raw), "p_raw": raw,
                    "src": r.get("source"), "gen": r.get("generated_at")})
    return out


def ww_allowed() -> bool:
    """Mag er iets bij WattWanneer worden opgevraagd? Eén schakelaar, dezelfde als voor de concurrentensnapshot."""
    return bool(competitors.SOURCES["wattwanneer"].get("enabled"))


def snapshot_wattwanneer(today: dt.date | None = None) -> Path:
    """Store today's WattWanneer forecast so we can score it later (one file per day).
    Raises on failure: build() vangt dat af en zet het in de bewaking."""
    if not ww_allowed():
        raise PermissionError("WattWanneer staat uit: geen toestemming (competitors.py)")
    today = today or dt.date.today()
    WW_DIR.mkdir(exist_ok=True)
    path = WW_DIR / f"{today.isoformat()}.json"
    payload = requests.get("https://wattwanneer.nl/public/week_forecast.json", timeout=30, headers=UA).json()
    slim = slim_rows(ww_rows(payload))
    if not any(r["p"] is not None for r in slim):
        raise ValueError(f"rijen zonder prijs; velden: {sorted(ww_rows(payload)[0])[:12]}")
    path.write_text(json.dumps(slim, separators=(",", ":")))
    return path


def snapshot_status(error: str | None = None, today: dt.date | None = None) -> dict:
    """Voor health.json: lukte de snapshot van vandaag, en van wanneer is het laatste bestand?
    Staat WattWanneer uit, dan is er niets te melden: `disabled` en geen fout."""
    today = today or dt.date.today()
    files = sorted(f.stem for f in WW_DIR.glob("*.json")) if WW_DIR.exists() else []
    last = files[-1] if files else None
    if error is None and not ww_allowed():
        return {"ok": True, "disabled": True, "last": last, "files": len(files)}
    ok = error is None and last == today.isoformat()
    out = {"ok": ok, "last": last, "files": len(files)}
    if not ok:
        out["error"] = (error or "geen snapshot van vandaag")[:200]
    return out


def wattwanneer_self_reported() -> dict | None:
    if not ww_allowed():
        return None
    try:
        a = requests.get("https://wattwanneer.nl/public/accuracy.json", timeout=30, headers=UA).json()
        u, w = a.get("user_accuracy", {}), a.get("window_metrics", {})
        return {
            "generated_at": a.get("generated_at"), "n_hours": u.get("entries"),
            "mae": a.get("mean_absolute_error_eur_kwh"),
            "within5": (u.get("within_5c_pct") or 0) / 100, "direction": (u.get("direction_accuracy_pct") or 0) / 100,
            "bullseye": w.get("window_hit_rate"), "window_dh": w.get("window_start_error_hours"),
        }
    except Exception as e:  # noqa: BLE001
        log.warning("wattwanneer accuracy fetch failed: %s", e)
        return None


def wattwanneer_scored(prices: pd.Series, days: int = 7, clean: bool = False) -> dict:
    """Score their stored snapshots with our own metric code, per horizon. With clean=True the
    cells that our gap-affected runs produced are dropped here too (snapshot day D = our anchor D+1),
    so both sides are judged on the same hours."""
    frames = []
    for f in sorted(WW_DIR.glob("*.json")):
        D = pd.Timestamp(f.stem)
        if clean and (D + pd.Timedelta(days=1)).date().isoformat() in GAP_ANCHORS:
            continue
        for r in json.loads(f.read_text()):
            if r["src"] != "model" or r["p"] is None:
                continue
            t = pd.Timestamp(r["t"]).tz_localize(TZ, ambiguous="NaT", nonexistent="shift_forward")
            if pd.isna(t):
                continue
            k = (t.normalize().tz_localize(None) - D).days - 1  # D+1+k -> horizon k
            frames.append((t.tz_convert("UTC"), int(k), float(r["p"])))
    out = {"days": days, "by_horizon": {}, "n_hours": 0, "headline": None}
    if not frames:
        return out
    df = pd.DataFrame(frames, columns=["time", "horizon", "forecast"]).drop_duplicates(["time", "horizon"], keep="last").set_index("time")
    df["actual"] = prices.reindex(df.index).values
    df = df.dropna(subset=["actual"])
    df = df[df.index > prices.index.max() - pd.Timedelta(days=days)]
    for k, g in df.groupby("horizon"):
        if 1 <= k <= 7:
            s = metrics.score(g["forecast"], g["actual"])
            if s:
                out["by_horizon"][str(int(k))] = _round(s)
    out["headline"] = out["by_horizon"].get("1")
    out["n_hours"] = int(out["headline"]["n_hours"]) if out["headline"] else 0
    return out


def verdict(o: dict | None, t: dict | None) -> str | None:
    if not o or not t or (o.get("n_hours") or 0) < 120:
        return None
    wins = sum([o["mae"] <= (t.get("mae") or 9), o["within5"] >= (t.get("within5") or 0),
                o["direction"] >= (t.get("direction") or 0), o["bullseye"] >= (t.get("bullseye") or 0)])
    return "beter_of_gelijk" if wins >= 3 else ("gelijkwaardig" if wins == 2 else "slechter")


LOG = DATA_DIR / "track_log.csv"
KEYS = ("mae", "within5", "direction", "bullseye", "bullseye_1h", "window_cost", "window_dh", "n_hours")


def append_log(day: str, o: dict, t_self: dict | None, t_scored: dict) -> None:
    """One row per day (last write of the day wins): our score, their self-reported score,
    their score by our meetlat. Permanent time series for looking back."""
    row = {"date": day}
    for prefix, src in (("ours", o.get("headline")), ("ww_self", t_self), ("ww_scored", t_scored.get("headline"))):
        for k in KEYS:
            row[f"{prefix}_{k}"] = (src or {}).get(k)
    new = pd.DataFrame([row])
    if LOG.exists():
        old = pd.read_csv(LOG)
        old = old[old["date"] != day]
        new = pd.concat([old, new])
    new.sort_values("date").to_csv(LOG, index=False)


def build(prices: pd.Series) -> dict:
    ww_error = None
    if ww_allowed():
        try:
            snapshot_wattwanneer()
        except Exception as e:  # noqa: BLE001
            ww_error = f"{type(e).__name__}: {e}"
            log.warning("wattwanneer snapshot failed: %s", ww_error)
    o = ours(prices)
    t_self = wattwanneer_self_reported()
    t_scored = wattwanneer_scored(prices)
    try:
        append_log(pd.Timestamp.now(tz=TZ).date().isoformat(), o, t_self, t_scored)
    except Exception as e:  # noqa: BLE001
        log.warning("track log append failed: %s", e)
    from .data import price_gaps
    gaps = price_gaps(prices, days=30)
    # Longer windows for /intern: 7 days is noise for bullseye (n=7); 30 days says something, and
    # "schoon" leaves out the runs that had a hole in the price series (both sides, same cells).
    periods = {
        "7": {"ours": o, "ww": t_scored},
        "30": {"ours": ours(prices, days=30), "ww": wattwanneer_scored(prices, days=30)},
        "30_schoon": {"ours": ours(prices, days=30, clean=True), "ww": wattwanneer_scored(prices, days=30, clean=True)},
    }
    return {
        "generated_at": pd.Timestamp.now(tz=TZ).isoformat(),
        "prices_complete": gaps.empty,
        "price_gap_hours": int(len(gaps)),
        "periods": periods,
        "by_slot": by_slot(prices),
        "ww_snapshot": snapshot_status(ww_error),
        "ours": o,
        "wattwanneer_self_reported": t_self,
        "wattwanneer_scored_by_us": t_scored,
        "verdict_vs_self_reported": verdict(o.get("headline"), t_self),
        "verdict_apples_to_apples": verdict(o.get("headline"), t_scored.get("headline")),
        "note": "Verdict needs >= 5 days of live history (120 hours). Horizon 1 = forecast made the day before day-ahead publication. "
                "bullseye_1h = cheapest 3h window within one hour of the real one; window_cost = EUR/kWh paid extra by charging in our window.",
    }


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    from . import data
    rec = build(data.load_prices())
    OUT.mkdir(exist_ok=True)
    (OUT / "track.json").write_text(json.dumps(rec, indent=1, ensure_ascii=False))
    print(json.dumps(rec, indent=1, ensure_ascii=False))
