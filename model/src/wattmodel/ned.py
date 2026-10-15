"""Nationaal Energie Dashboard (ned.nl) snapshots (backlog D2).

NED publishes an hourly forecast ~7 days ahead for wind, solar, offshore wind, gas-fired
generation, the electricity mix and electricity load, refreshed every 15 minutes. It only
stores the *latest* forecast per hour (for past hours `lastupdate` is 45 minutes after the
hour), so the API cannot tell what was forecast one or three days ahead. For an honest
backtest we therefore snapshot the forecast once a day, like the WattWanneer snapshots.
Needs NED_API_KEY (free account at ned.nl). Terms: source credit with logo and link.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import os

import pandas as pd
import requests

from .data import DATA_DIR

log = logging.getLogger(__name__)
NED_DIR = DATA_DIR / "ned"
BASE = "https://api.ned.nl/v1/utilizations"
# type id -> name; activity 1 = providing, 2 = consuming
TYPES = {1: ("wind", 1), 2: ("solar", 1), 17: ("wind_offshore", 1), 18: ("gas_power", 1), 27: ("mix", 1), 59: ("load", 2)}
CLS_FORECAST = 1


def _key() -> str:
    k = os.environ.get("NED_API_KEY")
    if not k:
        raise RuntimeError("NED_API_KEY not set")
    return k


def fetch_forecast(type_id: int, activity: int, start: dt.date, end: dt.date) -> pd.Series:
    """Hourly forecast capacity (kW) for one type, UTC index."""
    rows, page = [], 1
    while True:
        r = requests.get(BASE, timeout=60, headers={"X-AUTH-TOKEN": _key(), "accept": "application/ld+json"}, params={
            "point": 0, "type": type_id, "granularity": 5, "granularitytimezone": 0, "classification": CLS_FORECAST,
            "activity": activity, "validfrom[after]": start.isoformat(), "validfrom[strictly_before]": end.isoformat(),
            "page": page, "itemsPerPage": 200})
        if r.status_code != 200:
            raise RuntimeError(f"NED HTTP {r.status_code}: {r.text[:120]}")
        js = r.json()
        m = js.get("hydra:member", [])
        rows += m
        if "hydra:next" not in js.get("hydra:view", {}) or not m:
            break
        page += 1
    if not rows:
        return pd.Series(dtype="float64")
    s = pd.Series([float(x["capacity"]) for x in rows], index=pd.to_datetime([x["validfrom"] for x in rows], utc=True))
    return s[~s.index.duplicated(keep="last")].sort_index()


def snapshot(today: dt.date | None = None) -> dict:
    """Store today's 7-day NED forecast as one slim JSON per day (kW per hour per type)."""
    today = today or dt.date.today()
    NED_DIR.mkdir(exist_ok=True)
    path = NED_DIR / f"{today.isoformat()}.json"
    out = {"fetched_at": pd.Timestamp.now(tz="UTC").isoformat(), "unit": "kW", "series": {}}
    for tid, (name, act) in TYPES.items():
        s = fetch_forecast(tid, act, today, today + dt.timedelta(days=9))
        out["series"][name] = {t.isoformat(): round(v) for t, v in s.items()}
    path.write_text(json.dumps(out, separators=(",", ":")))
    horizon = max((pd.Timestamp(max(v)) for v in out["series"].values() if v), default=None)
    return {"path": str(path), "types": len(out["series"]), "through": horizon.isoformat() if horizon is not None else None}


def load_snapshots() -> pd.DataFrame:
    """All snapshots as a long frame: snapshot_day, type, time, kw. For the backtest later."""
    rows = []
    for f in sorted(NED_DIR.glob("*.json")):
        js = json.loads(f.read_text())
        for name, ser in js["series"].items():
            for t, v in ser.items():
                rows.append((f.stem, name, pd.Timestamp(t), v))
    return pd.DataFrame(rows, columns=["snapshot_day", "type", "time", "kw"])


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    print(snapshot())
