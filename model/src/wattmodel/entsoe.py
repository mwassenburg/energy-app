"""ENTSO-E Transparency Platform loader (needs ENTSOE_TOKEN in the environment).

Documents used:
  A44  day-ahead prices (official primary source; energy-charts is the key-less fallback)
  A65  day-ahead total load forecast (processType A01)
  A69  day-ahead wind & solar generation forecast (processType A01; psrType B16 solar, B18 offshore, B19 onshore)
Everything is resampled to hourly UTC and cached under model/data/entsoe_*.parquet.
"""
from __future__ import annotations

import datetime as dt
import logging
import os
import time
import xml.etree.ElementTree as ET

import pandas as pd
import requests

from .data import DATA_DIR

log = logging.getLogger(__name__)
BASE = "https://web-api.tp.entsoe.eu/api"
ZONES = {"nl": "10YNL----------L", "de": "10Y1001A1001A82H"}  # DE-LU bidding zone (since Oct 2018)
DE_AT_LU = "10Y1001A1001A63L"  # predecessor zone before 1 Oct 2018


def _zone(zone: str, day: dt.date) -> str:
    if zone == "de" and day < dt.date(2018, 10, 1):
        return DE_AT_LU
    return ZONES[zone]
PSR = {"B16": "solar", "B18": "wind_off", "B19": "wind_on"}
RES = {"PT15M": "15min", "PT30M": "30min", "PT60M": "1h"}


def _token() -> str:
    t = os.environ.get("ENTSOE_TOKEN")
    if not t:
        raise RuntimeError("ENTSOE_TOKEN not set")
    return t


def _get(params: dict, retries: int = 8) -> str:
    params = {"securityToken": _token(), **params}
    for attempt in range(retries):
        r = requests.get(BASE, params=params, timeout=120)
        if r.status_code == 200:
            return "" if "No matching data" in r.text[:2000] else r.text
        if r.status_code == 429:
            time.sleep(10 * (attempt + 1))
            continue
        if r.status_code == 400 and "No matching data" in r.text:
            return ""
        import re
        reason = re.findall(r"<text>(.*?)</text>", r.text, re.S)
        log.warning("ENTSO-E HTTP %s (%s %s): %s", r.status_code, params.get("documentType"), params.get("periodStart"), reason[:1] or r.text[:120])
        time.sleep(3 * (attempt + 1))
    raise RuntimeError("ENTSO-E request failed")


def _parse(xml: str, value_tag: str) -> pd.DataFrame:
    """Parse all TimeSeries/Period blocks into a long frame: time, psr, value."""
    if not xml:
        return pd.DataFrame(columns=["time", "psr", "value"])
    root = ET.fromstring(xml)
    ns = {"n": root.tag.split("}")[0].strip("{")}
    rows = []
    for ts in root.findall("n:TimeSeries", ns):
        psr_el = ts.find("n:MktPSRType/n:psrType", ns)
        psr = psr_el.text if psr_el is not None else ""
        for per in ts.findall("n:Period", ns):
            start = pd.Timestamp(per.find("n:timeInterval/n:start", ns).text)
            res = per.find("n:resolution", ns).text
            step = pd.Timedelta(RES.get(res, "1h"))
            last_val = None
            pts = {int(p.find("n:position", ns).text): float(p.find(f"n:{value_tag}", ns).text) for p in per.findall("n:Point", ns)}
            n = max(pts) if pts else 0
            for pos in range(1, n + 1):
                # A03 curves omit repeated values: carry the previous point forward.
                last_val = pts.get(pos, last_val)
                rows.append((start + step * (pos - 1), psr, last_val))
    return pd.DataFrame(rows, columns=["time", "psr", "value"])


def _hourly(df: pd.DataFrame, name: str) -> pd.Series:
    if df.empty:
        return pd.Series(dtype="float64", name=name)
    s = df.groupby("time")["value"].mean()
    s.index = pd.DatetimeIndex(s.index, tz="UTC")
    return s.resample("1h").mean().rename(name)


def _chunks(start: dt.date, end: dt.date, days: int = 28):
    a = start
    while a < end:
        b = min(a + dt.timedelta(days=days), end)
        yield a, b
        a = b


def fetch_prices(zone: str, start: dt.date, end: dt.date) -> pd.Series:
    parts = []
    for a, b in _chunks(start, end, days=365):
        xml = _get({"documentType": "A44", "in_Domain": ZONES[zone], "out_Domain": ZONES[zone],
                    "periodStart": a.strftime("%Y%m%d0000"), "periodEnd": b.strftime("%Y%m%d0000")})
        parts.append(_hourly(_parse(xml, "price.amount"), f"price_{zone}") / 1000.0)
    s = pd.concat(parts)
    return s[~s.index.duplicated(keep="last")].sort_index()


def fetch_quarters(zone: str, start: dt.date, end: dt.date) -> pd.Series:
    """Day-ahead prijzen in hun eigen resolutie (EUR/kWh, UTC); sinds 1 okt 2025 per kwartier.
    Geeft alleen kwartierdata terug, uurdagen vallen weg."""
    xml = _get({"documentType": "A44", "in_Domain": ZONES[zone], "out_Domain": ZONES[zone],
                "periodStart": start.strftime("%Y%m%d0000"), "periodEnd": end.strftime("%Y%m%d0000")})
    df = _parse(xml, "price.amount")
    if df.empty:
        return pd.Series(dtype="float64", name="price")
    s = df.groupby("time")["value"].mean() / 1000.0
    s.index = pd.DatetimeIndex(s.index, tz="UTC")
    s = s.sort_index()
    step = s.index.to_series().diff()
    return s[step.fillna(pd.Timedelta(minutes=15)) <= pd.Timedelta(minutes=15)].rename("price")


def fetch_load_forecast(zone: str, start: dt.date, end: dt.date) -> pd.Series:
    parts = []
    for a, b in _chunks(start, end):
        xml = _get({"documentType": "A65", "processType": "A01", "outBiddingZone_Domain": _zone(zone, a),
                    "periodStart": a.strftime("%Y%m%d0000"), "periodEnd": b.strftime("%Y%m%d0000")})
        parts.append(_hourly(_parse(xml, "quantity"), f"load_fc_{zone}"))
    s = pd.concat(parts)
    return s[~s.index.duplicated(keep="last")].sort_index()


def fetch_wind_solar_forecast(zone: str, start: dt.date, end: dt.date) -> pd.DataFrame:
    parts = []
    for a, b in _chunks(start, end):
        xml = _get({"documentType": "A69", "processType": "A01", "in_Domain": _zone(zone, a),
                    "periodStart": a.strftime("%Y%m%d0000"), "periodEnd": b.strftime("%Y%m%d0000")})
        df = _parse(xml, "quantity")
        cols = {}
        for psr, name in PSR.items():
            cols[f"{name}_fc_{zone}"] = _hourly(df[df.psr == psr], f"{name}_fc_{zone}")
        parts.append(pd.DataFrame(cols))
    df = pd.concat(parts)
    return df[~df.index.duplicated(keep="last")].sort_index()


def load_fundamentals(start: dt.date = dt.date(2018, 1, 1), zones=("nl", "de")) -> pd.DataFrame:
    """Day-ahead load + wind + solar forecasts, cached and incrementally refreshed."""
    path = DATA_DIR / "entsoe_fundamentals.parquet"
    end = dt.date.today() + dt.timedelta(days=2)
    if path.exists():
        df = pd.read_parquet(path)
        start = df.index.max().date() - dt.timedelta(days=3)
        old = df[df.index < pd.Timestamp(start, tz="UTC")]
    else:
        old = pd.DataFrame()
    frames = []
    for z in zones:
        log.info("ENTSO-E fundamentals %s %s..%s", z, start, end)
        frames.append(fetch_load_forecast(z, start, end))
        frames.append(fetch_wind_solar_forecast(z, start, end))
    new = pd.concat(frames, axis=1)
    df = pd.concat([old, new]).sort_index()
    df = df[~df.index.duplicated(keep="last")].astype("float32")
    df.to_parquet(path)
    return df


def load_prices_entsoe(start: dt.date = dt.date(2015, 1, 1)) -> pd.Series:
    """Official NL day-ahead prices in EUR/kWh, same shape as data.load_prices()."""
    path = DATA_DIR / "entsoe_prices_nl.parquet"
    end = dt.date.today() + dt.timedelta(days=2)
    if path.exists():
        s = pd.read_parquet(path)["price"]
        new = fetch_prices("nl", s.index.max().date() - dt.timedelta(days=3), end)
        s = pd.concat([s[s.index < new.index.min()], new.rename("price")])
    else:
        s = fetch_prices("nl", start, end).rename("price")
    s = s[~s.index.duplicated(keep="last")].sort_index()
    s.to_frame().to_parquet(path)
    return s
