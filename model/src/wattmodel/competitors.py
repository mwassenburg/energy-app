"""Dagelijkse snapshot van de voorspellingen van concurrenten (modelrapport A1).

Geen onderdeel van het model: dit bewaart alleen wat anderen om 14:00 publiceren, zodat we het
later naast de werkelijke prijs kunnen leggen. Een voorspelling is achteraf niet meer op te halen.

Per partij één bestand per dag in data/competitors/<partij>/<datum>.json:
    {"fetched_at", "source", "generated_at", "unit": "EUR/kWh", "resolution_min",
     "rows": [{"t": <UTC>, "p": <prijs zoals gepubliceerd>, "p_raw": <ongecorrigeerd of null>,
               "known": <true als het een veilingprijs is en geen voorspelling>}]}
De eerste geslaagde snapshot van de dag blijft staan; een herkansing om 14:30 overschrijft niets.
Mislukte pogingen staan in data/competitors/_log/<datum>.json, met de reden.

D-n rekenen we voor iedereen gelijk: een snapshot van dag S bevat voor dag S+1 de veilingprijs en
voor dag S+1+n de voorspelling "n dagen vooruit". Dat is dezelfde telling als dag +n in het
modelrapport en als onze eigen run van 13:10.

Bronnen en voorwaarden, nagelezen op 4 december 2026 (zie docs/dashboard.md):
  stroomvoorspeller        open JSON, "gratis en vrij te gebruiken, met bronvermelding" (CC BY 4.0)
  stroomprijsvoorspeller   open JSON, vrij met vermelding; niet vaker ophalen dan nodig
  epexpredictor            openbare API, BSD-3, "fair use is expected"
  jeroen                   openbare MCP-server; opeenvolgende voorspellingen bewaren mag zolang het
                           privé blijft en niets gepubliceerd of gedeeld wordt
  wattwanneer              UIT: ophalen, opslaan en automatisch vergelijken is verboden zonder
                           schriftelijke toestemming (privacy.html#hergebruik)
  markvis                  UIT: zonder donateurssleutel alleen t/m morgen, dus geen voorspelling
"""
from __future__ import annotations

import datetime as dt
import json
import logging
from pathlib import Path

import pandas as pd
import requests

from .data import DATA_DIR

log = logging.getLogger(__name__)
TZ = "Europe/Amsterdam"
COMP_DIR = DATA_DIR / "competitors"
UA = {"User-Agent": "stroomsignaal-vergelijking/1.0"}
TIMEOUT = 45


class FormatError(ValueError):
    """Het antwoord kwam binnen maar heeft niet de vorm die we kennen (nieuw formaat)."""


def _need(obj: dict, key: str, where: str):
    if not isinstance(obj, dict) or key not in obj:
        keys = sorted(obj)[:12] if isinstance(obj, dict) else type(obj).__name__
        raise FormatError(f"{where}: veld '{key}' ontbreekt; aanwezig: {keys}")
    return obj[key]


def _utc(value: str) -> str:
    """Tijdstip als UTC-tekst. Een tijdstip zonder tijdzone weigeren we: raden levert rond de
    klokwissel een uur verschil op zonder dat iemand het ziet."""
    t = pd.Timestamp(value)
    if t.tzinfo is None:
        raise FormatError(f"tijdstip zonder tijdzone: {value!r}")
    return t.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ")


def _num(v, per: float = 1.0) -> float | None:
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise FormatError(f"prijs is geen getal: {v!r}")
    return round(float(v) / per, 5)


# --- lezers: antwoord -> generated_at, resolutie in minuten, rijen -----------------------------

def parse_stroomvoorspeller(js: dict) -> dict:
    if _need(js, "unit", "stroomvoorspeller") != "EUR/MWh":
        raise FormatError(f"stroomvoorspeller: onverwachte eenheid {js['unit']!r}")
    rows = []
    for r in _need(js, "forecasts", "stroomvoorspeller"):
        rows.append({"t": _utc(_need(r, "time", "stroomvoorspeller.forecasts")),
                     "p": _num(_need(r, "predicted", "stroomvoorspeller.forecasts"), 1000),
                     "p_raw": _num(r.get("predicted_raw"), 1000), "known": False})
    # In "error" melden zij zelf als een run geen nieuwe voorspelling opleverde.
    return {"generated_at": js.get("generated_at"), "resolution_min": 60, "rows": rows, "note": js.get("error")}


def parse_stroomprijsvoorspeller(js: dict) -> dict:
    if _need(js, "eenheid", "stroomprijsvoorspeller") != "EUR/MWh":
        raise FormatError(f"stroomprijsvoorspeller: onverwachte eenheid {js['eenheid']!r}")
    rows = []
    for r in _need(js, "uren", "stroomprijsvoorspeller"):
        rows.append({"t": _utc(_need(r, "tijd", "stroomprijsvoorspeller.uren")),
                     "p": _num(_need(r, "p50", "stroomprijsvoorspeller.uren"), 1000), "p_raw": None,
                     "known": bool(_need(r, "bekend", "stroomprijsvoorspeller.uren"))})
    return {"generated_at": js.get("gegenereerd_utc"), "resolution_min": 60, "rows": rows, "note": js.get("run_type")}


def parse_epexpredictor(js: dict) -> dict:
    known_until = pd.Timestamp(_need(js, "knownUntil", "epexpredictor"))
    rows = []
    for r in _need(js, "prices", "epexpredictor"):
        start = _need(r, "startsAt", "epexpredictor.prices")
        rows.append({"t": _utc(start), "p": _num(_need(r, "total", "epexpredictor.prices"), 1000),
                     "p_raw": None, "known": bool(pd.Timestamp(start) <= known_until)})
    return {"generated_at": None, "resolution_min": 15, "rows": rows, "note": None}


def parse_jeroen(js: dict) -> dict:
    res = _need(js, "result", "jeroen")
    if res.get("isError"):
        raise FormatError(f"jeroen: de server meldt een fout: {json.dumps(res)[:160]}")
    c = _need(res, "structuredContent", "jeroen.result")
    if _need(c, "unit", "jeroen") != "EUR/kWh":
        raise FormatError(f"jeroen: onverwachte eenheid {c['unit']!r}")
    cols = _need(c, "columns", "jeroen")
    try:
        i_t, i_known, i_p50 = cols.index("time_utc"), cols.index("known_market_price"), cols.index("forecast_p50")
    except ValueError:
        raise FormatError(f"jeroen: kolommen veranderd: {cols}") from None
    rows = []
    for r in _need(c, "rows", "jeroen"):
        known = r[i_known] is not None
        rows.append({"t": _utc(r[i_t]), "p": _num(r[i_known] if known else r[i_p50]), "p_raw": None, "known": known})
    return {"generated_at": c.get("forecast_made_at_utc"), "resolution_min": 15, "rows": rows, "note": c.get("model")}


# --- ophalen ------------------------------------------------------------------------------------

def _get_json(url: str, params: dict | None = None) -> dict:
    r = requests.get(url, params=params, timeout=TIMEOUT, headers=UA)
    r.raise_for_status()
    return r.json()


def _fetch_jeroen() -> dict:
    """Eén aanroep van de openbare MCP-server (JSON-RPC over HTTP), zoals hun voorwaarden beschrijven."""
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "get_electricity_price_forecast", "arguments": {"days": 7, "resolution": "quarter"}}}
    r = requests.post("https://jeroen.nl/mcp", json=body, timeout=TIMEOUT,
                      headers={**UA, "Accept": "application/json, text/event-stream"})
    r.raise_for_status()
    return r.json()


def _fetch_stroomvoorspeller() -> dict:
    return _get_json("https://stroomvoorspeller.nl/data/forecast.json")


def _fetch_stroomprijsvoorspeller() -> dict:
    return _get_json("https://stroomprijsvoorspeller.nl/api/v1/voorspelling.json")


def _fetch_epexpredictor() -> dict:
    return _get_json("https://epexpredictor.batzill.com/prices", {
        "region": "NL", "unit": "EUR_PER_MWH", "surcharge": 0, "taxPercent": 0, "hourly": "false", "timezone": TZ})


# Volgorde = volgorde in het keuzemenu van het dashboard.
SOURCES: dict[str, dict] = {
    "jeroen": {
        "name": "Jeroen.nl", "enabled": True, "url": "https://jeroen.nl/mcp (get_electricity_price_forecast)",
        "fetch": _fetch_jeroen, "parse": parse_jeroen, "min_forecast_hours": 96,
        "terms": "Bewaren om te toetsen mag zolang het privé blijft en niets gepubliceerd of gedeeld wordt; "
                 "commercieel gebruik alleen met schriftelijke toestemming (jeroen.nl/api-voorwaarden).",
    },
    "wattwanneer": {
        "name": "WattWanneer", "enabled": False, "url": "https://wattwanneer.nl/public/week_forecast.json",
        "reason": "Niet toegestaan: WattWanneer verbiedt ophalen, opslaan en automatisch vergelijken zonder "
                  "schriftelijke toestemming, en het bestand geeft sinds eind november een weigering terug.",
        "terms": "https://wattwanneer.nl/privacy.html#hergebruik",
    },
    "stroomvoorspeller": {
        "name": "Stroomvoorspeller", "enabled": True, "url": "https://stroomvoorspeller.nl/data/forecast.json",
        "fetch": _fetch_stroomvoorspeller, "parse": parse_stroomvoorspeller, "min_forecast_hours": 120,
        "terms": "Gratis en vrij te gebruiken met bronvermelding naar stroomvoorspeller.nl (CC BY 4.0).",
    },
    "epexpredictor": {
        "name": "EpexPredictor", "enabled": True, "url": "https://epexpredictor.batzill.com/prices?region=NL",
        "fetch": _fetch_epexpredictor, "parse": parse_epexpredictor, "min_forecast_hours": 96,
        "terms": "Openbare dienst zonder garantie, 'fair use is expected' (BSD-3; data CC BY 4.0).",
    },
    "stroomprijsvoorspeller": {
        "name": "Stroomprijsvoorspeller", "enabled": True,
        "url": "https://stroomprijsvoorspeller.nl/api/v1/voorspelling.json",
        "fetch": _fetch_stroomprijsvoorspeller, "parse": parse_stroomprijsvoorspeller, "min_forecast_hours": 120,
        "terms": "Vrij te gebruiken met vermelding van 'stroomprijsvoorspeller' en de bronnen; niet vaker ophalen dan nodig.",
    },
    "markvis": {
        "name": "markvis.nl", "enabled": False, "url": "https://markvis.nl/data/latest_public.json",
        "reason": "Zonder donateurssleutel publiceert markvis.nl alleen t/m morgen; dat is om 14:00 al de "
                  "veilingprijs, dus er valt geen voorspelling te loggen. Zeven dagen vraagt een sleutel (donatie).",
        "terms": "API-sleutel na donatie via Ko-fi (5 euro voor een maand, 20 euro voor een jaar).",
    },
}


def enabled() -> list[str]:
    return [k for k, s in SOURCES.items() if s["enabled"]]


def _path(key: str, day: dt.date) -> Path:
    return COMP_DIR / key / f"{day.isoformat()}.json"


def _log_path(day: dt.date) -> Path:
    return COMP_DIR / "_log" / f"{day.isoformat()}.json"


def read_log(day: dt.date) -> dict:
    p = _log_path(day)
    return json.loads(p.read_text()) if p.exists() else {}


def _write_log(day: dt.date, key: str, entry: dict) -> None:
    logd = read_log(day)
    logd[key] = entry
    _log_path(day).parent.mkdir(parents=True, exist_ok=True)
    _log_path(day).write_text(json.dumps(logd, indent=1, ensure_ascii=False))


def snapshot(day: dt.date | None = None, now: pd.Timestamp | None = None) -> dict:
    """Haal elke ingeschakelde partij op waarvan vandaag nog geen snapshot staat. Faalt nooit als
    geheel: per partij komt de uitkomst in het logboek van de dag (ok, of de soort fout)."""
    now = now or pd.Timestamp.now(tz=TZ)
    day = day or now.date()
    out = {}
    for key in enabled():
        src, path = SOURCES[key], _path(key, day)
        if path.exists():
            out[key] = "al aanwezig"
            continue
        stamp = now.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ")
        try:
            raw = src["fetch"]()
        except Exception as e:  # noqa: BLE001
            _write_log(day, key, {"at": stamp, "ok": False, "kind": "ophalen", "error": f"{type(e).__name__}: {e}"[:300]})
            out[key] = "ophalen mislukt"
            log.warning("concurrent %s: ophalen mislukt: %s", key, e)
            continue
        try:
            parsed = src["parse"](raw)
        except Exception as e:  # noqa: BLE001
            _write_log(day, key, {"at": stamp, "ok": False, "kind": "formaat", "error": f"{type(e).__name__}: {e}"[:300]})
            out[key] = "niet te lezen"
            log.warning("concurrent %s: niet te lezen: %s", key, e)
            continue
        doc = {"fetched_at": stamp, "source": src["url"], "unit": "EUR/kWh", **parsed}
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(doc, separators=(",", ":"), ensure_ascii=False))
        _write_log(day, key, {"at": stamp, "ok": True, "rows": len(parsed["rows"])})
        out[key] = "opgeslagen"
    return out


# --- beoordelen ---------------------------------------------------------------------------------

def load(key: str, day: dt.date) -> dict | None:
    p = _path(key, day)
    return json.loads(p.read_text()) if p.exists() else None


def _forecast_series(doc: dict) -> pd.Series:
    rows = [(r["t"], r["p"]) for r in doc.get("rows", []) if not r.get("known") and r.get("p") is not None]
    if not rows:
        return pd.Series(dtype="float64")
    s = pd.Series([p for _, p in rows], index=pd.to_datetime([t for t, _ in rows], utc=True))
    return s[~s.index.duplicated(keep="last")].sort_index()


def check(day: dt.date) -> dict[str, dict]:
    """Per ingeschakelde partij: is de snapshot van vandaag bruikbaar? Vijf manieren om te falen:
    ontbreekt, onleesbaar (nieuw formaat), leeg, onvolledig, ongewijzigd sinds gisteren."""
    logd, out = read_log(day), {}
    for key in enabled():
        src, doc, entry = SOURCES[key], load(key, day), logd.get(key, {})
        res = {"name": src["name"], "ok": False, "problem": None, "detail": "", "fetched_at": None, "forecast_hours": 0}
        out[key] = res
        if doc is None:
            if entry.get("kind") == "formaat":
                res.update(problem="onleesbaar", detail=f"Antwoord niet te lezen, waarschijnlijk een nieuw formaat. {entry.get('error', '')}")
            elif entry:
                res.update(problem="ontbreekt", detail=f"Ophalen mislukt. {entry.get('error', '')}")
            else:
                res.update(problem="ontbreekt", detail="Er is vandaag geen poging gedaan om deze snapshot op te halen.")
            continue
        res["fetched_at"] = doc.get("fetched_at")
        s = _forecast_series(doc)
        step = doc.get("resolution_min", 60)
        hours = len(s) * step / 60
        res["forecast_hours"] = round(hours, 1)
        if s.empty:
            res.update(problem="leeg", detail="De snapshot bevat geen enkele voorspelde prijs.")
            continue
        expected = int((s.index.max() - s.index.min()) / pd.Timedelta(minutes=step)) + 1
        if hours < src["min_forecast_hours"]:
            res.update(problem="onvolledig", detail=f"Maar {hours:.0f} uur voorspelling, verwacht minstens {src['min_forecast_hours']}.")
            continue
        if len(s) < expected:
            res.update(problem="onvolledig", detail=f"{expected - len(s)} tijdstappen ontbreken binnen de reeks.")
            continue
        prev = load(key, day - dt.timedelta(days=1))
        if prev is not None:
            p = _forecast_series(prev)
            both = s.index.intersection(p.index)
            same_run = doc.get("generated_at") is not None and doc.get("generated_at") == prev.get("generated_at")
            if same_run or (len(both) * step / 60 >= 24 and float((s[both] - p[both]).abs().max()) < 1e-9):
                res.update(problem="ongewijzigd", detail="De voorspelling is gelijk aan die van gisteren; de bron is niet ververst.")
                continue
        res.update(ok=True, detail=f"{hours:.0f} uur voorspelling, per {'kwartier' if step == 15 else 'uur'}.")
    return out


# --- voor de vergelijking -----------------------------------------------------------------------

def frame(days_back: int = 60, today: dt.date | None = None) -> pd.DataFrame:
    """Alle snapshots als uurreeks: time (UTC), party, horizon, p, p_raw. Kwartieren worden per uur
    gemiddeld en een uur telt alleen mee als het compleet is. Alleen voorspellingen (geen
    veilingprijzen) en alleen horizon 1 tot en met 7."""
    today = today or pd.Timestamp.now(tz=TZ).date()
    cols = ["time", "party", "horizon", "p", "p_raw"]
    frames = []
    for key in enabled():
        d = COMP_DIR / key
        if not d.exists():
            continue
        for f in sorted(d.glob("*.json")):
            snap_day = dt.date.fromisoformat(f.stem)
            if (today - snap_day).days > days_back + 8:
                continue
            doc = json.loads(f.read_text())
            rows = [r for r in doc.get("rows", []) if not r.get("known") and r.get("p") is not None]
            if not rows:
                continue
            df = pd.DataFrame(rows)
            df["time"] = pd.to_datetime(df["t"], utc=True).dt.floor("h")
            df["p_raw"] = pd.to_numeric(df["p_raw"], errors="coerce")
            per_hour = 60 // doc.get("resolution_min", 60)
            g = df.groupby("time").agg(p=("p", "mean"), p_raw=("p_raw", "mean"), n=("p", "size"))
            g = g[g["n"] == per_hour].drop(columns="n").reset_index()
            local_day = g["time"].dt.tz_convert(TZ).dt.tz_localize(None).dt.normalize()
            g["horizon"] = (local_day - pd.Timestamp(snap_day)).dt.days - 1
            g["party"] = key
            frames.append(g[(g["horizon"] >= 1) & (g["horizon"] <= 7)][cols])
    if not frames:
        return pd.DataFrame(columns=cols)
    return pd.concat(frames, ignore_index=True)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    print(json.dumps(snapshot(), indent=1, ensure_ascii=False))
