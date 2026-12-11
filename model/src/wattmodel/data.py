"""Data loaders: EPEX NL day-ahead prices, Open-Meteo weather, holidays.

All data is public and key-less:
  * energy-charts.info (Fraunhofer ISE) -> EPEX day-ahead NL, EUR/MWh
  * open-meteo.com archive (ERA5) + forecast API -> weather
  * `holidays` package -> NL/DE/BE/FR public holidays
Everything is cached as parquet under model/data/.
"""
from __future__ import annotations

import datetime as dt
import logging
import time
from pathlib import Path

import holidays
import numpy as np
import pandas as pd
import requests

log = logging.getLogger(__name__)
DATA_DIR = Path(__file__).resolve().parents[2] / "data"
DATA_DIR.mkdir(exist_ok=True)


def load_env() -> None:
    """Read model/.env (KEY=VALUE lines) into os.environ without overriding existing vars."""
    import os
    env = Path(__file__).resolve().parents[2] / ".env"
    if env.exists():
        for line in env.read_text().splitlines():
            if "=" in line and not line.startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip())


load_env()

# Locations chosen to capture the drivers of the NL price: national demand
# weather, North Sea offshore wind, and German wind/solar that moves the
# interconnected price.
LOCATIONS = {
    "nl_center": (52.10, 5.30),   # De Bilt, national temperature/solar proxy
    "nl_coast": (52.90, 4.70),    # Den Helder, onshore/near-shore wind
    "northsea": (54.00, 4.00),    # offshore wind parks
    "de_north": (53.50, 9.00),    # North German wind
    "de_south": (48.80, 11.50),   # Bavarian solar
}
# Extra Duitse punten voor de schatting van de Duitse residuele last in de schaduwrun (hybride.py,
# test C2 van 10 dec 2026). Geen invoer van het gepubliceerde boommodel: dat blijft op LOCATIONS.
LOCATIONS_DE = {
    "de_sh": (54.5, 9.0),       # Sleeswijk-Holstein, wind
    "de_nds": (53.2, 7.6),      # Nedersaksen, wind
    "de_mv": (53.8, 12.2),      # Mecklenburg, wind
    "de_bb": (52.8, 13.0),      # Brandenburg, wind en zon
    "de_st": (52.0, 11.6),      # Saksen-Anhalt, wind
    "de_nrw": (51.6, 8.6),      # Noordrijn-Westfalen, wind en vraag
    "de_rp": (49.9, 7.4),       # Rijnland-Palts, wind
    "de_bight": (54.3, 6.8),    # Duitse Bocht, wind op zee
    "de_baltic": (54.8, 13.8),  # Oostzee, wind op zee
    "de_bw": (48.7, 9.2),       # Baden-Wuerttemberg, zon en vraag
    "de_fr": (49.5, 11.1),      # Franken, zon
    "de_sn": (51.3, 12.4),      # Saksen, zon
    "de_he": (50.1, 8.7),       # Hessen, vraag
}
# Weerpunten in de buurlanden voor de schatting van hun residuele last (schaduwrun, hybride18_buren, voorstel
# aanvulling 3.14). Nederland zit al in LOCATIONS. Geen invoer van het gepubliceerde boommodel.
LOCATIONS_BUREN = {
    "fr_paris": (48.85, 2.35),  # Parijs, vraag en temperatuur
    "fr_nord": (50.2, 2.8),     # Hauts-de-France, wind
    "fr_ouest": (47.9, -2.5),   # Bretagne, wind
    "fr_sud": (43.7, 4.0),      # Occitanie en Provence, zon en wind
    "be_center": (50.85, 4.35), # Brussel, vraag, zon en wind
    "at_ost": (48.2, 16.4),     # Wenen en Burgenland, vraag en wind
}
HOURLY_VARS = ["temperature_2m", "wind_speed_100m", "shortwave_radiation", "cloud_cover"]


def _get(url: str, params: dict, retries: int = 6, backoff: float = 3.0) -> dict:
    for attempt in range(retries):
        try:
            r = requests.get(url, params=params, timeout=60)
            if r.status_code == 200:
                js = r.json()
                if isinstance(js, dict) and js.get("error"):
                    raise RuntimeError(js.get("reason"))
                return js
            raise RuntimeError(f"HTTP {r.status_code}: {r.text[:200]}")
        except Exception as e:  # noqa: BLE001
            wait = backoff * (2 ** attempt)
            log.warning("request failed (%s), retry in %.0fs: %s", e, wait, url)
            time.sleep(wait)
    raise RuntimeError(f"giving up on {url}")


# --------------------------------------------------------------------------- prices
# Which price source the current run used (backlog D6: bronbewaking). Filled by load_prices(),
# read by forecast.py for health.json and the app. Energy-charts returns a licence field per
# response; for NL that is "CC BY 4.0 ... from Bundesnetzagentur | SMARD.de" (checked 15 Oct 2026).
PRICE_SOURCE: dict = {"primary": None, "license": None, "topup": None, "last_hour": None, "errors": []}


def fetch_prices(start: dt.date, end: dt.date) -> pd.Series:
    """EPEX day-ahead NL as hourly EUR/kWh, UTC index. Quarter-hour data (since
    Oct 2025) is averaged to hours, which is also how NL suppliers bill."""
    js = _get("https://api.energy-charts.info/price", {"bzn": "NL", "start": start.isoformat(), "end": end.isoformat()})
    PRICE_SOURCE["license"] = js.get("license_info") or js.get("license")
    idx = pd.to_datetime(js["unix_seconds"], unit="s", utc=True)
    s = pd.Series(js["price"], index=idx, name="price", dtype="float64") / 1000.0
    return s.resample("1h").mean().dropna()


def fetch_prices_energyzero(start: dt.date, end: dt.date) -> pd.Series:
    """Hourly day-ahead NL prices from EnergyZero (bare market price, excl. VAT).
    Publishes tomorrow's prices within minutes of the EPEX auction, well before
    energy-charts/ENTSO-E, so it is used to top up the most recent days only."""
    a = pd.Timestamp(start, tz="Europe/Amsterdam").tz_convert("UTC")
    b = pd.Timestamp(end, tz="Europe/Amsterdam").tz_convert("UTC")
    js = _get("https://api.energyzero.nl/v1/energyprices", {
        "fromDate": a.strftime("%Y-%m-%dT%H:%M:%S.000Z"), "tillDate": b.strftime("%Y-%m-%dT%H:%M:%S.999Z"),
        "interval": 4, "usageType": 1, "inclBtw": "false"})
    rows = js.get("Prices", [])
    if not rows:
        return pd.Series(dtype="float64", name="price")
    s = pd.Series([r["price"] for r in rows], index=pd.to_datetime([r["readingDate"] for r in rows], utc=True), name="price", dtype="float64")
    return s[~s.index.duplicated(keep="last")].sort_index()


def fetch_quarters_energyzero(start: dt.date, end: dt.date) -> pd.Series:
    """Kwartierprijzen (kale marktprijs, EUR/kWh, UTC) uit de publieke API van EnergyZero, voor de
    dagen start..end (exclusief). De oude api.energyzero.nl kent geen kwartieren; deze wel. Eén
    vraag geeft de gevraagde dag plus de dag ervoor en erna, dus we vragen om de drie dagen.
    Gecontroleerd 11 dec 2026: 20 en 22 nov exact gelijk aan energy-charts, uurgemiddelde van
    21 nov gelijk aan prices_nl.parquet. Vulde het gat van 21 nov 2026 (energy-charts null,
    ENTSO-E 0 van 96)."""
    rows = {}
    d = start + dt.timedelta(days=1)
    while d - dt.timedelta(days=1) < end:
        js = _get("https://public.api.energyzero.nl/public/v1/prices", {
            "date": d.strftime("%d-%m-%Y"), "interval": "INTERVAL_QUARTER",
            "energyType": "ENERGY_TYPE_ELECTRICITY"}, retries=2, backoff=2.0)
        for r in js.get("base") or []:
            a, b = pd.Timestamp(r["start"]), pd.Timestamp(r["end"])
            v = (r.get("price") or {}).get("value")
            if v is not None and b - a == pd.Timedelta(minutes=15):
                rows[a.tz_convert("UTC")] = float(v)
        d += dt.timedelta(days=3)
    if not rows:
        return pd.Series(dtype="float64", name="price")
    s = pd.Series(rows, dtype="float64", name="price").sort_index()
    lo = pd.Timestamp(start, tz="Europe/Amsterdam").tz_convert("UTC")
    hi = pd.Timestamp(end, tz="Europe/Amsterdam").tz_convert("UTC")
    return s[(s.index >= lo) & (s.index < hi)]


def fetch_quarters(start: dt.date, end: dt.date) -> pd.Series:
    """Raw 15-minute day-ahead prices (EUR/kWh) for the advanced quarter-hour planner and the
    quarter archive. Energy-charts first; when it fails or returns nulls (21 nov 2026: today's
    quarters came back as null) the missing quarters come from EnergyZero's public quarter API
    (sinds 11 dec 2026) and then from ENTSO-E A44 PT15M, if a token is set."""
    import os
    s = pd.Series(dtype="float64")
    try:
        js = _get("https://api.energy-charts.info/price", {"bzn": "NL", "start": start.isoformat(), "end": end.isoformat()}, retries=3)
        idx = pd.to_datetime(js["unix_seconds"], unit="s", utc=True)
        s = pd.Series(js["price"], index=idx, dtype="float64") / 1000.0
    except Exception as e:  # noqa: BLE001
        log.warning("energy-charts quarters failed (%s)", e)
    holes = bool(s.isna().any()) or s.empty
    s = s[~s.index.duplicated(keep="last")].sort_index()
    # only keep true quarter-hour data (hourly-only days are excluded); judged before dropping nulls
    hourly = len(s) > 1 and s.index.to_series().diff().min() > pd.Timedelta(minutes=15)
    s = s.dropna()
    if hourly:
        s = pd.Series(dtype="float64")
        holes = True
    if holes:
        try:
            extra = fetch_quarters_energyzero(start, end)
            extra = extra[~extra.index.isin(s.index)]
            if len(extra):
                log.info("EnergyZero adds %d quarters", len(extra))
                s = pd.concat([s, extra]).sort_index()
        except Exception as e:  # noqa: BLE001
            log.warning("EnergyZero quarters failed: %s", e)
    if holes and os.environ.get("ENTSOE_TOKEN"):
        try:
            from .entsoe import fetch_quarters as entsoe_quarters
            extra = entsoe_quarters("nl", start, end)
            extra = extra[~extra.index.isin(s.index)]
            if len(extra):
                log.info("ENTSO-E adds %d quarters", len(extra))
                s = pd.concat([s, extra]).sort_index()
        except Exception as e:  # noqa: BLE001
            log.warning("ENTSO-E quarters failed: %s", e)
    return s.rename("price") if len(s) else pd.Series(dtype="float64", name="price")


QUARTERS_START = pd.Timestamp("2025-10-01", tz="Europe/Amsterdam")  # EPEX day-ahead per kwartier sinds deze dag


def quarter_gaps(q: pd.Series) -> pd.DatetimeIndex:
    """Kwartieren die ontbreken tussen QUARTERS_START en het laatst bekende kwartier."""
    if q.empty:
        return pd.DatetimeIndex([], tz="UTC")
    full = pd.date_range(QUARTERS_START.tz_convert("UTC"), q.index.max(), freq="15min", tz="UTC")
    return full.difference(q.index)


def load_quarters(refresh_days: int = 10) -> pd.Series:
    """Archief van de ruwe kwartierprijzen (EUR/kWh, UTC) sinds 1 oktober 2025, naast het
    uurbestand prices_nl.parquet. Eerste keer: volledige backfill per maand; daarna alleen de
    laatste `refresh_days` dagen opnieuw ophalen (late correcties) plus morgen. Bron als
    fetch_quarters(): energy-charts, met EnergyZero (publieke kwartier-API) en ENTSO-E als terugval. Het uurgemiddelde van dit
    bestand is gelijk aan prices_nl.parquet (gecontroleerd 22 nov 2026: 0,00 EUR/MWh verschil)."""
    path = DATA_DIR / "prices_nl_15min.parquet"
    today = dt.date.today()
    if path.exists():
        # Eén kolom; de naam kan ontbreken (tot 4 dec 2026 schreef de aanvulling uit ENTSO-E het
        # bestand zonder kolomnaam weg, waarna elke volgende run hier op KeyError 'price' strandde).
        q = pd.read_parquet(path).iloc[:, 0].rename("price")
        a = max(QUARTERS_START.date(), q.index.max().tz_convert("Europe/Amsterdam").date() - dt.timedelta(days=refresh_days))
        new = fetch_quarters(a, today + dt.timedelta(days=2))
        q = pd.concat([q, new]) if len(new) else q
    else:
        parts, a = [], QUARTERS_START.date()
        while a <= today + dt.timedelta(days=1):
            b = min((pd.Timestamp(a) + pd.offsets.MonthBegin(1)).date(), today + dt.timedelta(days=2))
            log.info("quarters %s..%s", a, b)
            parts.append(fetch_quarters(a, b))
            a = b
        q = pd.concat([x for x in parts if len(x)])
    q = q.dropna()  # energy-charts geeft soms null voor dagen die het nog niet heeft (20-21 nov 2026)
    q = q[~q.index.duplicated(keep="last")].sort_index().rename("price")
    q = q[q.index >= QUARTERS_START.tz_convert("UTC")].astype("float64")
    gaps = quarter_gaps(q)
    if len(gaps):
        # Zelfde vangnet als fill_price_gaps(). De oude EnergyZero-API heeft geen kwartieren (getest
        # 22 nov 2026), de publieke API wel (11 dec 2026). Daarna ENTSO-E A44 PT15M, alleen met token.
        log.warning("kwartierreeks mist %d kwartieren (%s .. %s)", len(gaps), gaps.min(), gaps.max())
        try:
            a = pd.Timestamp(gaps.min()).tz_convert("Europe/Amsterdam").date()
            b = pd.Timestamp(gaps.max()).tz_convert("Europe/Amsterdam").date() + dt.timedelta(days=1)
            extra = fetch_quarters_energyzero(a, b).reindex(gaps).dropna()
            log.info("EnergyZero vult %d van %d kwartieren", len(extra), len(gaps))
            if len(extra):
                q = pd.concat([q, extra]).sort_index()
                q = q[~q.index.duplicated(keep="first")].rename("price")
                gaps = quarter_gaps(q)
        except Exception as e:  # noqa: BLE001
            log.warning("EnergyZero kwartieraanvulling mislukt: %s", e)
        import os
        if len(gaps) and os.environ.get("ENTSOE_TOKEN"):
            try:
                from .entsoe import fetch_quarters as entsoe_quarters
                a = pd.Timestamp(gaps.min()).tz_convert("Europe/Amsterdam").date() - dt.timedelta(days=1)
                b = pd.Timestamp(gaps.max()).tz_convert("Europe/Amsterdam").date() + dt.timedelta(days=1)
                extra = entsoe_quarters("nl", a, b).reindex(gaps).dropna()
                log.info("ENTSO-E vult %d van %d kwartieren", len(extra), len(gaps))
                q = pd.concat([q, extra]).sort_index()
                q = q[~q.index.duplicated(keep="first")]
            except Exception as e:  # noqa: BLE001
                log.warning("ENTSO-E kwartieraanvulling mislukt: %s", e)
    q = q.rename("price")  # concat met een reeks zonder naam wist de naam
    q.to_frame().to_parquet(path)
    return q



def price_gaps(prices: pd.Series, days: int = 30) -> pd.DatetimeIndex:
    """Hours missing in the last `days` days (up to the last known hour). A missing day silently
    breaks the lag features: on 10 Oct 2026 energy-charts delivered that day two days late and the
    forecasts for 13-15 Oct collapsed by ~10 ct. Hence fill_price_gaps() and the health check."""
    end = prices.index.max()
    start = max(prices.index.min(), end - pd.Timedelta(days=days))
    full = pd.date_range(start, end, freq="1h", tz="UTC")
    return full.difference(prices.index)


def fill_price_gaps(s: pd.Series, days: int = 40) -> pd.Series:
    """Fill missing hours of the recent past from EnergyZero (identical to EPEX hourly to 0.0 ct;
    checked 9-12 Oct 2026) and, with a token, ENTSO-E. Returns the series; remaining gaps are
    reported by price_gaps() and fail the daily run's health check."""
    gaps = price_gaps(s, days)
    if gaps.empty:
        return s
    log.warning("price series misses %d hours (%s .. %s); filling", len(gaps), gaps.min(), gaps.max())
    a, b = gaps.min().date() - dt.timedelta(days=1), gaps.max().date() + dt.timedelta(days=1)
    sources = [("EnergyZero", lambda: fetch_prices_energyzero(a, b))]
    import os
    if os.environ.get("ENTSOE_TOKEN"):
        from .entsoe import fetch_prices as entsoe_prices
        sources.append(("ENTSO-E", lambda: entsoe_prices("nl", a, b).rename("price")))
    for name, fn in sources:
        try:
            extra = fn().reindex(gaps).dropna()
        except Exception as e:  # noqa: BLE001
            log.warning("%s gap fill failed: %s", name, e)
            continue
        if len(extra):
            log.info("%s fills %d of %d missing hours", name, len(extra), len(gaps))
            s = pd.concat([s, extra]).sort_index()
            s = s[~s.index.duplicated(keep="first")]
            gaps = price_gaps(s, days)
        if gaps.empty:
            break
    return s


def load_prices(start: dt.date = dt.date(2015, 1, 1), refresh_days: int = 10) -> pd.Series:
    path = DATA_DIR / "prices_nl.parquet"
    today = dt.date.today()
    if path.exists():
        s = pd.read_parquet(path)["price"]
        last = s.index.max().date()
        a, b = last - dt.timedelta(days=refresh_days), today + dt.timedelta(days=2)
        try:
            new = fetch_prices(a, b)
            PRICE_SOURCE["primary"] = "energy-charts"
        except Exception as e:  # noqa: BLE001
            # energy-charts returns 503s now and then; EnergyZero carries the same hourly prices.
            PRICE_SOURCE["errors"].append(f"energy-charts: {str(e)[:120]}")
            log.warning("energy-charts failed (%s); falling back to EnergyZero", e)
            try:
                new = fetch_prices_energyzero(a, b)
                PRICE_SOURCE["primary"] = "energyzero"
                PRICE_SOURCE["license"] = "EnergyZero (terugval; ongedocumenteerde API, alleen als noodoplossing)"
            except Exception as e2:  # noqa: BLE001
                import os
                PRICE_SOURCE["errors"].append(f"EnergyZero: {str(e2)[:120]}")
                if not os.environ.get("ENTSOE_TOKEN"):
                    raise
                log.warning("EnergyZero failed too (%s); falling back to ENTSO-E", e2)
                from .entsoe import fetch_prices as entsoe_prices
                new = entsoe_prices("nl", a, b).rename("price")
                PRICE_SOURCE["primary"] = "entsoe"
                PRICE_SOURCE["license"] = "ENTSO-E Transparency Platform (terugval; day-ahead-prijzen staan niet op de lijst voor vrij hergebruik)"
        if new.empty:
            raise RuntimeError("no recent prices from any source")
        s = pd.concat([s[s.index < new.index.min()], new])
    else:
        parts = []
        y = start.year
        while y <= today.year:
            a, b = dt.date(y, 1, 1), min(dt.date(y, 12, 31), today + dt.timedelta(days=2))
            log.info("prices %s..%s", a, b)
            parts.append(fetch_prices(a, b))
            y += 1
        s = pd.concat(parts)
        PRICE_SOURCE["primary"] = "energy-charts"
    s = s[~s.index.duplicated(keep="last")].sort_index()
    # Top up with EnergyZero when it already has hours beyond energy-charts (tomorrow after ~13:00).
    try:
        ez = fetch_prices_energyzero(today - dt.timedelta(days=1), today + dt.timedelta(days=2))
        extra = ez[ez.index > s.index.max()]
        if len(extra):
            log.info("EnergyZero adds %d hours through %s", len(extra), extra.index.max())
            s = pd.concat([s, extra])
            PRICE_SOURCE["topup"] = f"EnergyZero, {len(extra)} uur tot {extra.index.max().tz_convert('Europe/Amsterdam').strftime('%d-%m %H:%M')}"
    except Exception as e:  # noqa: BLE001
        log.warning("EnergyZero top-up failed: %s", e)
        PRICE_SOURCE["errors"].append(f"EnergyZero: {str(e)[:120]}")
    s = fill_price_gaps(s)
    s.to_frame().to_parquet(path)
    PRICE_SOURCE["last_hour"] = s.index.max().tz_convert("Europe/Amsterdam").isoformat()
    return s


# --------------------------------------------------------------------------- weather
def _weather_frame(js: dict, prefix: str) -> pd.DataFrame:
    h = js["hourly"]
    df = pd.DataFrame({k: v for k, v in h.items() if k != "time"}, index=pd.to_datetime(h["time"], utc=True))
    df.columns = [f"{prefix}_{c}" for c in df.columns]
    return df.astype("float32")


def fetch_weather_archive(start: dt.date, end: dt.date, locations: dict | None = None, retries: int = 6) -> pd.DataFrame:
    frames = []
    for name, (lat, lon) in (locations or LOCATIONS).items():
        js = _get("https://archive-api.open-meteo.com/v1/archive", {
            "latitude": lat, "longitude": lon, "start_date": start.isoformat(), "end_date": end.isoformat(),
            "hourly": ",".join(HOURLY_VARS), "timezone": "UTC"}, retries=retries)
        frames.append(_weather_frame(js, name))
        time.sleep(0.5)
    return pd.concat(frames, axis=1)


def fetch_weather_forecast(days: int = 10, past_days: int = 3) -> pd.DataFrame:
    frames = []
    for name, (lat, lon) in LOCATIONS.items():
        js = _get("https://api.open-meteo.com/v1/forecast", {
            "latitude": lat, "longitude": lon, "forecast_days": days, "past_days": past_days,
            "hourly": ",".join(HOURLY_VARS), "timezone": "UTC"})
        frames.append(_weather_frame(js, name))
    return pd.concat(frames, axis=1)


def fetch_weather_forecast_multi(locations: dict, days: int = 10, past_days: int = 7, retries: int = 3) -> pd.DataFrame:
    """Verwachting voor meerdere punten in één aanvraag (Open-Meteo neemt lijsten met coördinaten aan).
    Weinig herhalingen: dit voedt alleen de schaduwrun en mag de gewone run niet lang ophouden."""
    names = list(locations)
    js = _get("https://api.open-meteo.com/v1/forecast", {
        "latitude": ",".join(str(locations[n][0]) for n in names), "longitude": ",".join(str(locations[n][1]) for n in names),
        "forecast_days": days, "past_days": past_days, "hourly": ",".join(HOURLY_VARS), "timezone": "UTC"}, retries=retries)
    js = js if isinstance(js, list) else [js]
    if len(js) != len(names):
        raise RuntimeError(f"{len(js)} punten terug, {len(names)} gevraagd")
    return pd.concat([_weather_frame(j, n) for j, n in zip(js, names)], axis=1)


def load_weather(start: dt.date = dt.date(2015, 1, 1)) -> pd.DataFrame:
    """Archive weather (ERA5), fetched in yearly chunks and cached per year.
    ERA5 lags ~5 days behind real time; the forecast API's past_days fills
    the gap at feature-build time."""
    today = dt.date.today()
    parts = []
    for y in range(start.year, today.year + 1):
        path = DATA_DIR / f"weather_{y}.parquet"
        a, b = dt.date(y, 1, 1), min(dt.date(y, 12, 31), today)
        if path.exists():
            df = pd.read_parquet(path)
            if y < today.year or df.index.max().date() >= today - dt.timedelta(days=7):
                parts.append(df)
                continue
        log.info("weather %s", y)
        df = fetch_weather_archive(a, b)
        df.to_parquet(path)
        parts.append(df)
    w = pd.concat(parts).sort_index()
    return w[~w.index.duplicated(keep="last")]


WEATHER_DE_PATH = DATA_DIR / "weather_de.parquet"
WEATHER_DE_START = dt.date(2022, 1, 1)


def load_weather_de(path: Path | None = None, today: dt.date | None = None, max_age_days: int = 4,
                    locations: dict | None = None) -> pd.DataFrame:
    """Gemeten weer (ERA5) op de extra Duitse punten vanaf 2022, in een eigen bestand.

    Haalt alleen het ontbrekende staartje op, en pas als het bestand meer dan `max_age_days` achterloopt
    (de verwachting van zeven dagen terug dicht het gat, zie hybride.live_weather_de). Mislukt het ophalen,
    dan gaat de run door op wat er ligt; weinig herhalingen, want dit mag de gewone run niet ophouden."""
    path, today = path or WEATHER_DE_PATH, today or dt.date.today()
    have = pd.read_parquet(path) if path.exists() else None
    last = have.dropna(how="all").index.max().date() if have is not None and len(have) else None
    if last is not None and (today - last).days <= max_age_days:
        return have
    try:
        new = fetch_weather_archive(last + dt.timedelta(days=1) if last else WEATHER_DE_START, today, locations or LOCATIONS_DE, retries=2).dropna(how="all")
    except Exception as e:  # noqa: BLE001
        if have is None:
            raise
        log.warning("weer extra Duitse punten niet bijgewerkt, verder met stand van %s: %s", last, e)
        return have
    w = new if have is None else pd.concat([have, new])
    w = w[~w.index.duplicated(keep="last")].sort_index()
    w.to_parquet(path)
    return w


WEATHER_DE_FC_PATH = DATA_DIR / "weather_de_verwachting.parquet"
FC_FETCHED_COL = "_opgehaald"


def load_weather_de_forecast(path: Path | None = None, now: pd.Timestamp | None = None, max_age_hours: float = 36.0,
                             keep_days: int = 21, locations: dict | None = None) -> tuple[pd.DataFrame, str]:
    """Verwachting op de extra Duitse punten, met een vangnet voor als Open-Meteo weigert (429 vanaf cloud-adressen).

    Elke geslaagde aanvraag wordt bewaard in `path` (de laatste `keep_days` dagen plus de verwachting vooruit; de run
    commit het bestand mee). Mislukt de aanvraag, dan gebruikt de run de bewaarde verwachting zolang die niet ouder
    is dan `max_age_hours`: met drie runs per dag is dat de verwachting van een of twee runs terug. Ouder dan dat,
    of geen bestand: de fout gaat door en de kolommen van de 18 punten blijven die run leeg.
    Geeft (verwachting, toelichting); de toelichting is leeg als de aanvraag gewoon slaagde."""
    path, now = path or WEATHER_DE_FC_PATH, now or pd.Timestamp.now(tz="UTC")
    have = pd.read_parquet(path) if path.exists() else None
    try:
        fc = fetch_weather_forecast_multi(locations or LOCATIONS_DE, days=10, past_days=7)
    except Exception as e:  # noqa: BLE001
        fetched = have[FC_FETCHED_COL].max() if have is not None and len(have) else None
        age = (now - fetched).total_seconds() / 3600 if fetched is not None else None
        if age is None or age > max_age_hours:
            raise RuntimeError(f"verwachting niet op te halen en geen bruikbare bewaarde stand"
                               f"{'' if age is None else f' (laatste is {age:.0f} uur oud)'}: {e}") from e
        log.warning("verwachting extra Duitse punten niet op te halen, verder met die van %s: %s", fetched, e)
        have = have[have.index >= fetched.floor("D") - pd.Timedelta(days=7)]   # zelfde venster als een verse aanvraag
        return have.drop(columns=FC_FETCHED_COL), (f"verwachting van {fetched.tz_convert('Europe/Amsterdam').strftime('%d-%m %H:%M')} "
                                                   f"gebruikt, Open-Meteo gaf geen antwoord")
    try:   # bewaren mag de run niet raken
        keep = fc.assign(**{FC_FETCHED_COL: now})
        if have is not None:
            keep = pd.concat([have[have.index < fc.index.min()], keep])
        keep = keep[keep.index >= now - pd.Timedelta(days=keep_days)]
        keep.to_parquet(path)
    except Exception as e:  # noqa: BLE001
        log.warning("verwachting extra Duitse punten niet bewaard: %s", e)
    return fc, ""


WEATHER_BUREN_PATH = DATA_DIR / "weather_buren.parquet"
WEATHER_BUREN_FC_PATH = DATA_DIR / "weather_buren_verwachting.parquet"
BUREN_EC_PATH = DATA_DIR / "buren_ec.parquet"
BUREN_EC_START = dt.date(2022, 1, 1)
BUREN_EC = {"Load": "load", "Wind onshore": "wind_on", "Wind offshore": "wind_off", "Solar": "solar"}


def load_weather_buren(path: Path | None = None, today: dt.date | None = None) -> pd.DataFrame:
    """Gemeten weer (ERA5) op de punten in de buurlanden vanaf 2022; zoals load_weather_de."""
    return load_weather_de(path or WEATHER_BUREN_PATH, today, locations=LOCATIONS_BUREN)


def load_weather_buren_forecast(path: Path | None = None, now: pd.Timestamp | None = None) -> tuple[pd.DataFrame, str]:
    """Verwachting op de punten in de buurlanden, met hetzelfde vangnet als load_weather_de_forecast."""
    return load_weather_de_forecast(path or WEATHER_BUREN_FC_PATH, now, locations=LOCATIONS_BUREN)


def fetch_buren_ec(country: str, start: dt.date, end: dt.date) -> pd.DataFrame:
    """Gemeten vraag, wind en zon per uur in GW van Energy-Charts (public_power), kolommen <land>_<reeks>."""
    r = requests.get("https://api.energy-charts.info/public_power", params={"country": country, "start": start.isoformat(),
                     "end": end.isoformat()}, timeout=120, headers={"User-Agent": "stroomsignaal-model/1.0"})
    r.raise_for_status()
    js = r.json()
    idx = pd.to_datetime(js["unix_seconds"], unit="s", utc=True)
    cols = {BUREN_EC[p["name"]]: pd.Series(p["data"], index=idx, dtype="float64") / 1000
            for p in js["production_types"] if p["name"] in BUREN_EC}
    return pd.DataFrame(cols).resample("h").mean().add_prefix(f"{country}_")


def load_buren_ec(path: Path | str | None = None, today: dt.date | None = None, landen: tuple = ("fr", "be", "nl", "at"),
                  overlap_days: int = 3) -> pd.DataFrame:
    """Gemeten vraag, wind en zon van de buurlanden vanaf 2022, in een eigen bestand. Haalt alleen het staartje
    op (met een paar dagen overlap: Energy-Charts vult de laatste uren nog aan), per maand, en bewaart het.
    Mislukt het ophalen, dan gaat de run door op wat er ligt."""
    path, today = Path(path or BUREN_EC_PATH), today or dt.date.today()
    have = pd.read_parquet(path) if path.exists() else None
    start = (have.dropna(how="all").index.max().date() - dt.timedelta(days=overlap_days)) if have is not None and len(have) else BUREN_EC_START
    try:
        frames = []
        for c in landen:
            parts = []
            for m in pd.date_range(pd.Timestamp(start).replace(day=1), pd.Timestamp(today), freq="MS"):
                s, e = max(m.date(), start), min((m + pd.offsets.MonthEnd(0)).date(), today)
                parts.append(fetch_buren_ec(c, s, e))
            frames.append(pd.concat(parts))
        new = pd.concat(frames, axis=1)
    except Exception as e:  # noqa: BLE001
        if have is None:
            raise
        log.warning("buurlanddata niet bijgewerkt, verder met stand van %s: %s", start, e)
        return have
    new = new[~new.index.duplicated(keep="last")]
    df = new if have is None else pd.concat([have[have.index < new.index.min()], new])
    df = df.sort_index()
    df.to_parquet(path)
    return df


WEATHER_MODELS = ("ecmwf_ifs025", "gfs_seamless", "icon_seamless")   # mix in de schaduwrun (Modelrapport aanvulling 3.12)
WEATHER_MODELS_FC_PATH = DATA_DIR / "weather_modellen_verwachting.parquet"


def fetch_weather_forecast_models(locations: dict, models: tuple = WEATHER_MODELS, days: int = 10, past_days: int = 7,
                                  retries: int = 2) -> pd.DataFrame:
    """Verwachting per weermodel voor meerdere punten in één aanvraag. Kolommen: <punt>_<grootheid>_<model>.
    Weinig herhalingen: dit voedt alleen de schaduwrun en mag de gewone run niet lang ophouden."""
    names = list(locations)
    js = _get("https://api.open-meteo.com/v1/forecast", {
        "latitude": ",".join(str(locations[n][0]) for n in names), "longitude": ",".join(str(locations[n][1]) for n in names),
        "forecast_days": days, "past_days": past_days, "hourly": ",".join(HOURLY_VARS), "models": ",".join(models),
        "timezone": "UTC"}, retries=retries)
    js = js if isinstance(js, list) else [js]
    if len(js) != len(names):
        raise RuntimeError(f"{len(js)} punten terug, {len(names)} gevraagd")
    fc = pd.concat([_weather_frame(j, n) for j, n in zip(js, names)], axis=1)
    missing = [f"{n}_{v}_{m}" for n in names for v in HOURLY_VARS for m in models if f"{n}_{v}_{m}" not in fc]
    if missing:
        raise RuntimeError(f"{len(missing)} reeksen ontbreken, eerste: {missing[0]}")
    return fc


def split_weather_models(fc: pd.DataFrame, models: tuple = WEATHER_MODELS) -> dict[str, pd.DataFrame]:
    """Per weermodel een tabel met de gewone kolomnamen (<punt>_<grootheid>)."""
    out = {}
    for m in models:
        cols = [c for c in fc if c.endswith(f"_{m}")]
        out[m] = fc[cols].rename(columns={c: c[: -len(m) - 1] for c in cols})
    return out


def load_weather_models_forecast(path: Path | None = None, now: pd.Timestamp | None = None, max_age_hours: float = 36.0,
                                 keep_days: int = 21) -> tuple[dict[str, pd.DataFrame], str]:
    """Verwachting per weermodel op alle 18 punten, met hetzelfde vangnet als load_weather_de_forecast: een eigen
    aanvraag en een eigen bewaard bestand, zodat een weigering hier de kolommen op 18 punten niet raakt.
    Geeft (verwachting per model, toelichting); de toelichting is leeg als de aanvraag gewoon slaagde."""
    path, now = path or WEATHER_MODELS_FC_PATH, now or pd.Timestamp.now(tz="UTC")
    have = pd.read_parquet(path) if path.exists() else None
    try:
        fc = fetch_weather_forecast_models({**LOCATIONS, **LOCATIONS_DE})
    except Exception as e:  # noqa: BLE001
        fetched = have[FC_FETCHED_COL].max() if have is not None and len(have) else None
        age = (now - fetched).total_seconds() / 3600 if fetched is not None else None
        if age is None or age > max_age_hours:
            raise RuntimeError(f"verwachting per weermodel niet op te halen en geen bruikbare bewaarde stand"
                               f"{'' if age is None else f' (laatste is {age:.0f} uur oud)'}: {e}") from e
        log.warning("verwachting per weermodel niet op te halen, verder met die van %s: %s", fetched, e)
        have = have[have.index >= fetched.floor("D") - pd.Timedelta(days=7)]
        return split_weather_models(have.drop(columns=FC_FETCHED_COL)), (
            f"verwachting van {fetched.tz_convert('Europe/Amsterdam').strftime('%d-%m %H:%M')} gebruikt, Open-Meteo gaf geen antwoord")
    try:   # bewaren mag de run niet raken
        keep = fc.assign(**{FC_FETCHED_COL: now})
        if have is not None:
            keep = pd.concat([have[have.index < fc.index.min()], keep])
        keep = keep[keep.index >= now - pd.Timedelta(days=keep_days)]
        keep.to_parquet(path)
    except Exception as e:  # noqa: BLE001
        log.warning("verwachting per weermodel niet bewaard: %s", e)
    return split_weather_models(fc), ""


# --------------------------------------------------------------------------- calendar
def holiday_flags(index: pd.DatetimeIndex) -> pd.DataFrame:
    years = range(index.min().year, index.max().year + 2)
    local_days = index.tz_convert("Europe/Amsterdam").date
    out = {}
    for code in ["NL", "DE", "BE", "FR"]:
        h = holidays.country_holidays(code, years=years)
        out[f"hol_{code.lower()}"] = np.fromiter((d in h for d in local_days), dtype="int8", count=len(index))
    return pd.DataFrame(out, index=index)
