"""Bouwstenen voor het dashboard: vraag en aanbod komende week, brandstof en CO2, merit order.

Geen onderdeel van het model en geen invoer ervan: het prijsmodel gebruikt vraag en aanbod nog
niet. Dit schrijft alleen bestanden voor grafiek 3, 4 en 5 in out/dashboard/.

Elke waarde krijgt een soort mee, zodat het dashboard die kan tonen:
    meting                wat er is gemeten
    externe verwachting   wat een ander publiceert (NED voor NL, ENTSO-E day-ahead voor DE)
    geschat               eigen schatting, hieronder beschreven; nooit stilzwijgend opgevuld
Wat geen bron heeft en niet te schatten is (WKK apart van gas, kolenprijs) blijft leeg.

Bronnen, nagelezen bij de bron op 4 december 2026:
  energy-charts.info (Fraunhofer ISE)   meting per bron en opgesteld vermogen, NL en DE. Geeft geen
                                        weekverwachting: voor NL geen wind en zon, voor DE t/m vandaag.
  NED (snapshots in data/ned)           NL: vraag, wind op land, wind op zee, zon en gas, ~7 dagen vooruit
  ENTSO-E (entsoe_fundamentals.parquet) DE: vraag, wind en zon t/m morgen
  Open-Meteo                            weersverwachting, invoer voor de schatting van Duitse wind en zon
  Yahoo Finance                         TTF=F (ICE Endex TTF front month, EUR/MWh) en CO2.L (SparkChange
                                        Physical Carbon EUA ETC, EUR, volgt de EUA-spotprijs). Voor kolen
                                        (API2) bestaat geen gratis reeks meer: MTF=F geeft geen data.

Eigen schattingen:
  DE wind en zon na morgen   boommodel van de ENTSO-E-verwachting op het weer van de vijf modelpunten,
                             getraind op 2025 en 2026. Op november 2026 met gemeten weer: residuele last
                             gemiddeld 4 GW ernaast. Met een weersverwachting is dat meer.
  DE vraag na morgen         hetzelfde uur van dezelfde weekdag, gemiddeld over de laatste twee weken
  kern, kolen, overig        gemiddelde van de meting per uur van de dag over de laatste zeven dagen
  gas DE                     idem (voor NL geeft NED een verwachting)
  interconnectie             sluitpost: vraag min al het aanbod hierboven. Positief is import.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
from pathlib import Path

import numpy as np
import pandas as pd
import requests

from . import merit
from .data import DATA_DIR

log = logging.getLogger(__name__)
TZ = "Europe/Amsterdam"
OUT = Path(__file__).resolve().parents[2] / "out"
DASH = OUT / "dashboard"
UA = {"User-Agent": "stroomsignaal-dashboard/1.0"}
EC = "https://api.energy-charts.info"
KNIK_GW = 57.0
# Geijkte schaarstecurve uit hoofdstuk 3 van het modelrapport (merit.py, 5 okt t/m 4 dec 2026).
CURVE = {"niveau": 23.6, "helling": 0.39, "extra": 4.1, "knik": KNIK_GW, "ijkpunt_gw": 40.0,
         "geijkt_op": "5 oktober t/m 4 december 2026"}
METING, EXTERN, GESCHAT = "meting", "externe verwachting", "geschat"

# energy-charts naam -> onze reeks. WKK heeft geen eigen reeks: die zit in gas.
EC_SERIES = {
    "Wind onshore": "wind_land", "Wind offshore": "wind_zee", "Solar": "zon", "Nuclear": "kern",
    "Fossil hard coal": "kolen", "Fossil brown coal / lignite": "kolen", "Fossil gas": "gas",
    "Biomass": "overig", "Waste": "overig", "Others": "overig", "Hydro Run-of-River": "overig",
    "Hydro water reservoir": "overig", "Fossil oil": "overig", "Fossil coal-derived gas": "overig",
    "Geothermal": "overig", "Load": "vraag",
}
# Opgesteld vermogen voor de merit order (energy-charts naam -> blok).
EC_INSTALLED = {"Nuclear": "kern", "Fossil hard coal": "kolen", "Fossil gas": "gas", "Biomass": "biomassa", "Waste": "afval"}


# --- ophalen ------------------------------------------------------------------------------------

def _get(url: str, params: dict, tries: int = 3) -> dict:
    """Kort volhouden bij een tijdelijke weigering (429) of storing; daarna opgeven en het gat laten zien."""
    import time

    for attempt in range(tries):
        r = requests.get(url, params=params, timeout=60, headers=UA)
        if r.status_code in (429, 500, 502, 503, 504) and attempt < tries - 1:
            time.sleep(8 * (attempt + 1))
            continue
        r.raise_for_status()
        return r.json()
    raise RuntimeError(f"geen antwoord van {url}")


def fetch_weather_forecast(days: int = 9) -> pd.DataFrame:
    """Weersverwachting op de vijf modelpunten (zelfde punten en variabelen als het model)."""
    from .data import HOURLY_VARS, LOCATIONS, _weather_frame

    frames = []
    for name, (lat, lon) in LOCATIONS.items():
        js = _get("https://api.open-meteo.com/v1/forecast", {"latitude": lat, "longitude": lon, "forecast_days": days,
                                                              "hourly": ",".join(HOURLY_VARS), "timezone": "UTC"})
        frames.append(_weather_frame(js, name))
    return pd.concat(frames, axis=1)


def fetch_measured(country: str, start: dt.date, end: dt.date) -> pd.DataFrame:
    """Meting per bron in GW per uur (UTC), kolommen zijn onze reeksnamen."""
    js = _get(f"{EC}/public_power", {"country": country, "start": start.isoformat(), "end": end.isoformat()})
    return measured_frame(js)


def measured_frame(js: dict) -> pd.DataFrame:
    idx = pd.to_datetime(js["unix_seconds"], unit="s", utc=True)
    cols: dict[str, pd.Series] = {}
    for p in js["production_types"]:
        name = EC_SERIES.get(p["name"])
        if not name:
            continue
        s = pd.Series(p["data"], index=idx, dtype="float64") / 1000
        cols[name] = s if name not in cols else cols[name].add(s, fill_value=0)
    # Kwartieren naar uren; een uur zonder enkele waarde blijft leeg.
    return pd.DataFrame(cols).resample("h").mean()


def fetch_installed(country: str) -> dict:
    js = _get(f"{EC}/installed_power", {"country": country, "time_step": "yearly"})
    return installed(js)


def installed(js: dict) -> dict:
    """Laatste jaar met een waarde, per blok in GW."""
    out = {}
    for p in js["production_types"]:
        name = EC_INSTALLED.get(p["name"])
        vals = [(y, v) for y, v in zip(js["time"], p["data"]) if v is not None]
        if name and vals:
            out[name] = {"gw": round(float(vals[-1][1]), 2), "jaar": str(vals[-1][0])}
    return out


def fetch_fuel(ticker: str, rng: str = "3mo") -> pd.Series:
    last: Exception | None = None
    for host in ("query1", "query2"):       # Yahoo weigert geregeld een van de twee (429)
        try:
            return fuel_series(_get(f"https://{host}.finance.yahoo.com/v8/finance/chart/{ticker}", {"range": rng, "interval": "1d"}, tries=2))
        except Exception as e:  # noqa: BLE001
            last = e
    raise last


FUEL_CACHE = DATA_DIR / "brandstof_dag.csv"


def merge_fuels(cache: pd.DataFrame, fresh: dict[str, pd.Series | None]) -> pd.DataFrame:
    """Nieuwe slotkoersen bij de bewaarde reeks voegen. Mislukt het ophalen, dan blijven de eerder
    opgehaalde koersen staan (het zijn echte koersen); een dag zonder koers wordt niet opgevuld."""
    out = cache.copy()
    for col, s in fresh.items():
        if col not in out:
            out[col] = np.nan
        if s is not None and len(s):
            out = out.reindex(out.index.union(s.index))
            out.loc[s.index, col] = s
    return out.sort_index()


def fuel_series(js: dict) -> pd.Series:
    res = (js.get("chart") or {}).get("result") or []
    if not res or not res[0].get("timestamp"):
        return pd.Series(dtype="float64")
    idx = pd.to_datetime(res[0]["timestamp"], unit="s", utc=True).tz_convert(TZ).normalize().tz_localize(None)
    s = pd.Series(res[0]["indicators"]["quote"][0]["close"], index=idx, dtype="float64").dropna()
    return s[~s.index.duplicated(keep="last")]


# --- schattingen --------------------------------------------------------------------------------

def hour_of_day_mean(s: pd.Series, index: pd.DatetimeIndex, days: int = 7) -> pd.Series:
    """Gemiddelde per uur van de dag (lokale tijd) over de laatste `days` dagen met een meting."""
    s = s.dropna()
    if s.empty:
        return pd.Series(np.nan, index=index)
    s = s[s.index > s.index.max() - pd.Timedelta(days=days)]
    prof = s.groupby(s.index.tz_convert(TZ).hour).mean()
    return pd.Series(index.tz_convert(TZ).hour.map(prof).to_numpy(dtype="float64"), index=index)


def same_hour_of_week(s: pd.Series, index: pd.DatetimeIndex, weeks: int = 2) -> pd.Series:
    """Hetzelfde uur van dezelfde weekdag, gemiddeld over de laatste `weeks` weken met een waarde."""
    s = s.dropna()
    out = pd.Series(np.nan, index=index)
    for t in index:
        vals, back = [], t - pd.Timedelta(days=7)
        while len(vals) < weeks and back >= t - pd.Timedelta(days=7 * (weeks + 3)):
            if back in s.index:
                vals.append(s[back])
            back -= pd.Timedelta(days=7)
        if len(vals) == weeks:
            out[t] = float(np.mean(vals))
    return out


WX_COLS = ["wind_speed_100m", "shortwave_radiation"]


def _wx_features(w: pd.DataFrame) -> pd.DataFrame:
    x = w[[c for c in w.columns if any(c.endswith(k) for k in WX_COLS)]].astype("float64").copy()
    local = x.index.tz_convert(TZ)
    x["hour"], x["doy"] = local.hour, local.dayofyear
    return x[sorted(x.columns)]


def estimate_de_renewables(weather_hist: pd.DataFrame, fundamentals: pd.DataFrame, weather_fc: pd.DataFrame) -> pd.DataFrame:
    """Duitse wind op land, wind op zee en zon (GW) uit de weersverwachting. Zie de kop van dit bestand."""
    from sklearn.ensemble import HistGradientBoostingRegressor

    x_hist, x_fc = _wx_features(weather_hist), _wx_features(weather_fc).dropna()
    out = pd.DataFrame(index=x_fc.index)
    for col, name in (("wind_on_fc_de", "wind_land"), ("wind_off_fc_de", "wind_zee"), ("solar_fc_de", "zon")):
        d = x_hist.join(fundamentals[col] / 1000).dropna()
        m = HistGradientBoostingRegressor(max_iter=300, learning_rate=0.06, random_state=0).fit(d[x_hist.columns], d[col])
        out[name] = np.clip(m.predict(x_fc[x_hist.columns]), 0, None)
    return out


# --- grafiek 3 ----------------------------------------------------------------------------------

def _long(frame: pd.DataFrame, land: str, kinds: pd.DataFrame | str) -> pd.DataFrame:
    rows = []
    for col in frame.columns:
        s = frame[col].dropna()
        kind = kinds if isinstance(kinds, str) else kinds[col].reindex(s.index)
        rows.append(pd.DataFrame({"tijd": s.index, "land": land, "reeks": col, "gw": s.round(2).to_numpy(), "soort": kind if isinstance(kind, str) else kind.to_numpy()}))
    return pd.concat(rows, ignore_index=True) if rows else pd.DataFrame(columns=["tijd", "land", "reeks", "gw", "soort"])


def nl_blocks(ned: dict, measured: pd.DataFrame, index: pd.DatetimeIndex) -> pd.DataFrame:
    """NL per uur: NED-verwachting waar die er is, schatting voor kern, kolen en overig, import als sluitpost."""
    ser = {k: pd.Series({pd.Timestamp(t): v / 1e6 for t, v in vals.items()}, dtype="float64") for k, vals in ned["series"].items()}
    ext = pd.DataFrame({"vraag": ser.get("load"), "wind_land": ser.get("wind"), "wind_zee": ser.get("wind_offshore"),
                        "zon": ser.get("solar"), "gas": ser.get("gas_power")}).reindex(index)
    est = pd.DataFrame({k: hour_of_day_mean(measured[k], index) for k in ("kern", "kolen", "overig") if k in measured}, index=index)
    supply = ext[["wind_land", "wind_zee", "zon", "gas"]].join(est)
    # Sluitpost alleen waar vraag en alle aanbodreeksen bekend zijn: anders zou het gat in een bron import lijken.
    est["interconnectie"] = (ext["vraag"] - supply.sum(axis=1)).where(ext["vraag"].notna() & supply.notna().all(axis=1))
    return pd.concat([_long(ext, "NL", EXTERN), _long(est, "NL", GESCHAT)], ignore_index=True)


def de_blocks(fundamentals: pd.DataFrame, measured: pd.DataFrame, est_ren: pd.DataFrame | None, index: pd.DatetimeIndex) -> pd.DataFrame:
    """DE per uur: ENTSO-E t/m morgen, daarna eigen schatting. Residuele last = vraag min wind en zon."""
    f = fundamentals / 1000
    ext = pd.DataFrame({"vraag": f["load_fc_de"], "wind_land": f["wind_on_fc_de"], "wind_zee": f["wind_off_fc_de"], "zon": f["solar_fc_de"]}).reindex(index)
    # ENTSO-E laat zon 's nachts leeg; dat is nul, geen gat (zelfde keuze als merit.frame).
    ext["zon"] = ext["zon"].where(ext["zon"].notna() | ext["wind_land"].isna(), 0.0)
    own = pd.DataFrame({"vraag": same_hour_of_week(f["load_fc_de"], index)}, index=index)
    if est_ren is not None:
        own = own.join(est_ren.reindex(index))
    core = ext.combine_first(own).reindex(columns=["vraag", "wind_land", "wind_zee", "zon"])
    kinds = pd.DataFrame({c: np.where(ext[c].notna(), EXTERN, GESCHAT) for c in core.columns}, index=index)
    core["residuele_last"] = core["vraag"] - core["wind_land"] - core["wind_zee"] - core["zon"]
    kinds["residuele_last"] = np.where((kinds[["vraag", "wind_land", "wind_zee", "zon"]] == EXTERN).all(axis=1), EXTERN, GESCHAT)
    est = pd.DataFrame({k: hour_of_day_mean(measured[k], index) for k in ("kolen", "gas", "overig") if k in measured}, index=index)
    supply = core[["wind_land", "wind_zee", "zon"]].join(est)
    est["interconnectie"] = (core["vraag"] - supply.sum(axis=1)).where(core["vraag"].notna() & supply.notna().all(axis=1))
    return pd.concat([_long(core, "DE", kinds), _long(est, "DE", GESCHAT)], ignore_index=True)


def latest_ned() -> tuple[dict | None, str | None]:
    d = DATA_DIR / "ned"
    files = sorted(d.glob("*.json")) if d.exists() else []
    if not files:
        return None, None
    js = json.loads(files[-1].read_text())
    return js, js.get("fetched_at")


# --- grafiek 5 ----------------------------------------------------------------------------------

def tight_hours(blocks: pd.DataFrame) -> list[dict]:
    """Per dag het krapste uur in NL: vraag min wind en zon het hoogst. Dat uur gaat de merit order in."""
    nl = blocks[blocks["land"] == "NL"].pivot_table(index="tijd", columns="reeks", values="gw")
    need = ["vraag", "wind_land", "wind_zee", "zon"]
    if nl.empty or not set(need) <= set(nl.columns):
        return []
    nl = nl.dropna(subset=need)
    nl["rest"] = nl["vraag"] - nl["wind_land"] - nl["wind_zee"] - nl["zon"]
    out = []
    for day, g in nl.groupby(nl.index.tz_convert(TZ).date):
        if len(g) < 20:      # geen volledige dag: geen eerlijk "krapste uur"
            continue
        t = g["rest"].idxmax()
        out.append({"dag": day.isoformat(), "uur": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "vraag_gw": round(float(g.loc[t, "vraag"]), 2),
                    "wind_gw": round(float(g.loc[t, "wind_land"] + g.loc[t, "wind_zee"]), 2), "zon_gw": round(float(g.loc[t, "zon"]), 2)})
    return out[:7]


# --- bouwen -------------------------------------------------------------------------------------

def _try(what: str, fn, errors: dict):
    try:
        return fn()
    except Exception as e:  # noqa: BLE001
        errors[what] = f"{type(e).__name__}: {e}"[:200]
        log.warning("bouwstenen: %s mislukt: %s", what, e)
        return None


def build(now: pd.Timestamp | None = None) -> dict:
    """Schrijf bouwstenen_uur.csv, brandstof_dag.csv en merit.json. Een bron die faalt laat zijn deel
    leeg en komt met de fout in de status; het vorige bestand blijft dan niet stilzwijgend staan."""
    now = now or pd.Timestamp.now(tz="UTC")
    DASH.mkdir(parents=True, exist_ok=True)
    errors: dict[str, str] = {}
    today = now.tz_convert(TZ).normalize()
    index = pd.date_range(today.tz_convert("UTC"), (today + pd.Timedelta(days=8)).tz_convert("UTC"), freq="h", inclusive="left")
    since = (today - pd.Timedelta(days=8)).date()
    fundamentals = pd.read_parquet(DATA_DIR / "entsoe_fundamentals.parquet")

    empty = pd.DataFrame()
    m_nl = _try("meting NL (energy-charts)", lambda: fetch_measured("nl", since, today.date()), errors)
    m_de = _try("meting DE (energy-charts)", lambda: fetch_measured("de", since, today.date()), errors)
    ned, ned_at = latest_ned()
    if ned is None:
        errors["NED"] = "geen snapshot in data/ned"

    def renewables():
        years = sorted({today.year - 1, today.year})
        hist = pd.concat([pd.read_parquet(DATA_DIR / f"weather_{y}.parquet") for y in years if (DATA_DIR / f"weather_{y}.parquet").exists()])
        return estimate_de_renewables(hist, fundamentals, fetch_weather_forecast())

    est_ren = _try("schatting DE wind en zon (Open-Meteo)", renewables, errors)
    parts = []
    if ned is not None:
        parts.append(nl_blocks(ned, m_nl if m_nl is not None else empty, index))
    parts.append(de_blocks(fundamentals, m_de if m_de is not None else empty, est_ren, index))
    blocks = pd.concat(parts, ignore_index=True)
    out = blocks.copy()
    out["tijd"] = out["tijd"].dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    out.to_csv(DASH / "bouwstenen_uur.csv", index=False)

    # Grafiek 4: dagkoersen, geen opvulling van weekenden; kolen blijft leeg zolang er geen bron is.
    ttf = _try("TTF (Yahoo TTF=F)", lambda: fetch_fuel("TTF=F"), errors)
    eua = _try("EUA (Yahoo CO2.L)", lambda: fetch_fuel("CO2.L"), errors)
    cache = pd.read_csv(FUEL_CACHE, index_col="dag", parse_dates=True) if FUEL_CACHE.exists() else pd.DataFrame()
    fuels = merge_fuels(cache, {"ttf_eur_mwh": ttf, "eua_eur_ton": eua})
    fuels.index.name = "dag"
    fuels.round(2).to_csv(FUEL_CACHE, date_format="%Y-%m-%d")
    ttf, eua = fuels["ttf_eur_mwh"], fuels["eua_eur_ton"]
    fuels["kolen_eur_ton"] = np.nan
    fuels = fuels[fuels.index >= (today.tz_localize(None) - pd.Timedelta(days=45))].round(2)
    fuels.index.name = "dag"
    fuels.to_csv(DASH / "brandstof_dag.csv", date_format="%Y-%m-%d")

    inst = _try("opgesteld vermogen NL (energy-charts)", lambda: fetch_installed("nl"), errors) or {}
    last = lambda s: None if s is None or s.dropna().empty else {"waarde": round(float(s.dropna().iloc[-1]), 2), "dag": s.dropna().index[-1].strftime("%Y-%m-%d")}  # noqa: E731
    rl = blocks[(blocks["land"] == "DE") & (blocks["reeks"] == "residuele_last")]
    doc = {
        "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "opgesteld_nl": inst,
        "krapste_uur_per_dag": tight_hours(blocks),
        "brandstof": {"ttf_eur_mwh": last(ttf), "eua_eur_ton": last(eua), "kolen_eur_ton": None},
        "schaarstecurve": CURVE,
        "gaskostprijs_ct_kwh": None if not (last(ttf) and last(eua)) else round(merit.gas_cost(last(ttf)["waarde"], last(eua)["waarde"]), 1),
        "residuele_last_de": [{"tijd": t.strftime("%Y-%m-%dT%H:%M:%SZ"), "gw": g, "soort": s} for t, g, s in zip(rl["tijd"], rl["gw"], rl["soort"])],
        "ned_snapshot": ned_at,
        "fouten": errors,
    }
    (DASH / "merit.json").write_text(json.dumps(doc, indent=1, ensure_ascii=False))
    log.info("bouwstenen: %d rijen, %d dagkoersen, %d fouten", len(out), len(fuels), len(errors))
    return doc


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    build()
