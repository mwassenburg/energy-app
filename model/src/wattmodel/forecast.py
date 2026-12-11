"""Daily production run: refresh data, (re)train, forecast 7 days, write JSON.

Output (D18: twee bestanden, want niet alles mag openbaar):
  - model/out/forecast.json, openbaar: alleen wat de schermen nodig hebben
      hours      known prices (today + tomorrow if published) and forecasts, one row
                 per hour with source = "epex" | "forecast", horizon, and a confidence band
      windows    cheapest contiguous windows of 1/2/3/5/10/24 hours over the horizon
      days, quarters, top_cheap, top_expensive, week_mean, week_summary
      meta       anchor day, generated_at, training holdout MAE per horizon, prijsbron
      accuracy   onze eigen backtest plus een samenvatting van de live trefzekerheid
      health     korte samenvatting: ok, ankerdag, duur, welke controles faalden
  - model/out/forecast-intern.json, niet openbaar: de meting tegenover WattWanneer (hun
    voorwaarden verbieden doorlevering), de volledige gezondheidscontroles en de details van
    de trefzekerheid. Alleen te lezen via /api/intern/forecast, achter de code van /intern.

Vóór het schrijven gaat de uitkomst door sanity.check (D28): een voorspelling die extreem
afwijkt of onmogelijke waarden bevat wordt niet gepubliceerd, het vorige bestand blijft staan.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import os
from pathlib import Path

import numpy as np
import pandas as pd

from . import data, metrics, notify, sanity
from .bias import BiasCorrector, run_slot
from .model import HORIZONS, ForecastModel, TrainConfig, last_full_day

log = logging.getLogger(__name__)
TZ = "Europe/Amsterdam"
OUT = Path(__file__).resolve().parents[2] / "out"
WINDOWS = [1, 2, 3, 5, 10, 24]
# Typical absolute error per horizon (EUR/kWh) used for the confidence band until
# we have enough live track record to replace it with measured quantiles.
DEFAULT_BAND = {1: 0.02, 2: 0.022, 3: 0.024, 4: 0.026, 5: 0.028, 6: 0.03, 7: 0.032}


def tomorrow_nl(now: pd.Timestamp | None = None) -> dt.date:
    """De kalenderdag na vandaag in Nederland.

    Niet "nu plus 24 uur": op 25 oktober 2026 duurt de dag 25 uur, en dan komt middernacht plus
    24 uur uit op 23:00 diezelfde dag. Daardoor stond tomorrow_published die hele dag onterecht op
    True, en meldde /intern dat de prijzen van morgen binnen waren terwijl ze dat niet waren.
    """
    now = pd.Timestamp.now(tz=TZ) if now is None else now
    return now.date() + dt.timedelta(days=1)


def live_weather(era5: pd.DataFrame) -> pd.DataFrame:
    fc = data.fetch_weather_forecast(days=10, past_days=3)[era5.columns]
    w = pd.concat([era5[era5.index < fc.index.min()], fc])
    return w[~w.index.duplicated(keep="last")].sort_index()


def explain(row_day: pd.DataFrame, weather: pd.DataFrame) -> str:
    """One-line Dutch explanation of why a day is cheap/expensive, like WattWanneer's."""
    idx = row_day.index
    local = idx.tz_convert(TZ)
    bits = []
    if local[0].dayofweek >= 5:
        bits.append("het is weekend, dus de vraag is lager")
    w = weather.reindex(idx)
    wind = w[[c for c in w.columns if c.endswith("wind_speed_100m")]].mean(axis=1).mean()
    rad = w[[c for c in w.columns if c.endswith("shortwave_radiation")]].mean(axis=1).mean()
    if wind > 35 and rad > 150:
        bits.append("er is veel zon en wind")
    elif wind > 35:
        bits.append("er staat veel wind")
    elif rad > 150:
        bits.append("er is veel zon")
    elif wind < 15 and rad < 60:
        bits.append("het is windstil en bewolkt, dus weinig goedkope stroom")
    return (", en ".join(bits).capitalize() + ".") if bits else "Een gemiddelde dag qua vraag en weer."


# Backlog 25: one short sentence per part of the day. The app prefixes the part word itself
# ("Vanmiddag", "Morgenavond", "Zaterdagnacht"); `text` is the neutral form for lists.
CLAUSES = {"de wind valt weg", "de wind trekt aan", "de zon ontbreekt"}
PARTS = [("nacht", 0, 6, "'s Nachts"), ("ochtend", 6, 12, "'s Ochtends"), ("middag", 12, 18, "'s Middags"), ("avond", 18, 24, "'s Avonds")]


def explain_parts(day_prices: pd.Series, weather: pd.DataFrame) -> list[dict]:
    """Why each part of the day is cheaper or dearer than the day mean, from the same weather
    features the model uses (wind at 100 m over the five locations, radiation, temperature) plus
    the demand profile (night = little demand, morning/evening = peak)."""
    if day_prices.empty:
        return []
    local = day_prices.index.tz_convert(TZ)
    hours = local.hour
    w = weather.reindex(day_prices.index)
    wind = w[[c for c in w.columns if c.endswith("wind_speed_100m")]].mean(axis=1)
    rad = w[[c for c in w.columns if c.endswith("shortwave_radiation")]].mean(axis=1)
    temp = w["nl_center_temperature_2m"] if "nl_center_temperature_2m" in w else pd.Series(np.nan, index=w.index)
    day_mean = float(day_prices.mean()) * 100
    wind_day = float(wind.mean())
    threshold = max(1.0, 0.08 * abs(day_mean))  # ct
    offday = local[0].dayofweek >= 5
    out = []
    for part, a, b, label in PARTS:
        m = (hours >= a) & (hours < b)
        if m.sum() < 3:
            continue
        p_mean = float(day_prices[m].mean()) * 100
        delta = p_mean - day_mean
        wp, rp, tp = float(wind[m].mean()), float(rad[m].mean()), float(temp[m].mean())
        verdict = "lager" if delta <= -threshold else "hoger" if delta >= threshold else "gemiddeld"
        reasons: list[str] = []
        if verdict == "lager":
            if part == "middag" and rp > 80:
                reasons.append("veel zon" if rp > 150 else "zon")
            if wp > 35 or (wp > 25 and wp > wind_day + 5):
                reasons.append("veel wind" if wp > 35 else "meer wind")
            if part == "nacht":
                reasons.append("weinig vraag")
            if not reasons:
                reasons.append("minder vraag" if part == "middag" else "de wind trekt aan" if wp > wind_day + 3 else "minder vraag")
        elif verdict == "hoger":
            if wp < 15 or (wp < 25 and wp < wind_day - 5):
                reasons.append("weinig wind" if wp < 15 else "minder wind")
            if part in ("ochtend", "avond"):
                reasons.append("veel vraag" if not offday else "de avondpiek" if part == "avond" else "de ochtendpiek")
            if part == "middag" and rp < 80:
                reasons.append("weinig zon")
            if not np.isnan(tp) and tp < 5:
                reasons.append("kou")
            if not reasons:
                # Night above the day mean is usually a sunny midday pulling the mean down, not demand.
                if wp < wind_day - 3:
                    reasons.append("de wind valt weg")
                elif part == "nacht":
                    reasons.append("de zon ontbreekt" if float(rad.mean()) > 80 else "weinig aanbod")
                else:
                    reasons.append("veel vraag")
        reasons = reasons[:2]
        if verdict == "gemiddeld":
            tail = "rond het daggemiddelde"
        else:
            word = "goedkoper" if verdict == "lager" else "duurder"
            # Noun phrases take "door"; a clause ("de wind valt weg") takes a colon.
            clause = any(r in CLAUSES for r in reasons)
            tail = (f"{word}: {reasons[0]}" if clause else f"{word} door {reasons[0]}") if len(reasons) == 1 else f"{word}: {reasons[0]} en {reasons[1]}"
        out.append({"part": part, "start": int(a), "end": int(b), "mean": round(p_mean / 100, 4), "delta": round(delta / 100, 4),
                    "verdict": verdict, "reasons": reasons, "tail": tail, "text": f"{label} {tail}."})
    return out


# Backlog 45: one word per day about how sure we are. Known prices are "zeker"; the first three
# forecast days "vrij zeker" (backtest MAE 2.1 to 2.6 ct); beyond that, or when the day's forecast
# band is wide relative to its mean, "onzeker".
def confidence(day_hours: list[dict]) -> str:
    if all(h["source"] == "epex" for h in day_hours):
        return "zeker"
    horizon = max(h.get("horizon", 0) for h in day_hours)
    mean = abs(sum(h["price"] for h in day_hours) / max(1, len(day_hours)))
    band = DEFAULT_BAND.get(int(horizon), 0.032)
    if horizon <= 3 and band < 0.4 * max(mean, 0.05):
        return "vrij zeker"
    return "onzeker"


DAY_NAMES = ["maandag", "dinsdag", "woensdag", "donderdag", "vrijdag", "zaterdag", "zondag"]


def week_summary(days: list[dict], series: pd.Series) -> dict:
    """Backlog 47: the week in five short lines, from the day means, the dagdeelzinnen and the
    cheapest 3-hour window. Neutral day names (the app or push adds nothing). Prices are bare EPEX;
    the app shows the lines as they are, so no amounts, only moments and reasons."""
    days = days[:7]  # seven distinct weekday names: today through +6
    if len(days) < 3:
        return {}
    # Eerst een kalenderdag verder, dan pas lokaliseren: 24 uur optellen na middernacht komt op een
    # 25-uursdag uit op 23:00 diezelfde dag, en dan viel het laatste uur buiten de reeks.
    last = (pd.Timestamp(days[-1]["date"]) + pd.Timedelta(days=1)).tz_localize(TZ)
    series = series[series.index < last]
    today = pd.Timestamp.now(tz=TZ).date().isoformat()
    tomorrow = tomorrow_nl().isoformat()
    name = lambda d: "vandaag" if d["date"] == today else "morgen" if d["date"] == tomorrow else DAY_NAMES[pd.Timestamp(d["date"]).dayofweek]  # noqa: E731
    by_mean = sorted(days, key=lambda d: d["mean"])
    cheap = [d for d in by_mean[:2] if d["mean"] < by_mean[len(by_mean) // 2]["mean"] * 0.85] or by_mean[:1]
    dear = by_mean[-1]
    lines = []
    # 1. cheap days with their reason from the day sentence or the parts
    reasons = []
    for d in cheap:
        parts = d.get("parts") or []
        r = next((p for p in parts if p["verdict"] == "lager" and ("wind" in " ".join(p["reasons"]) or "zon" in " ".join(p["reasons"]))), None)
        if r:
            reasons.append(r["reasons"][0])
    reason = " en ".join(dict.fromkeys(reasons)) if reasons else None
    lines.append(f"Goedkoop op {' en '.join(name(d) for d in cheap)}" + (f" door {reason}." if reason else "."))
    # 2. dear moment: the dearest day's dearest part
    dparts = [p for p in (dear.get("parts") or []) if p["verdict"] == "hoger"]
    if dparts:
        dp = max(dparts, key=lambda p: p["delta"])
        n = name(dear)
        when = (f"van{dp['part']}" if n == "vandaag" else f"morgen{dp['part']}" if n == "morgen" else f"{n}{dp['part']}")
        lines.append(f"Duur {when}: {' en '.join(dp['reasons'])}.")
    else:
        lines.append(f"Duurste dag: {name(dear)}.")
    # 3. best moment to charge: cheapest 3h window over the week
    start, mean = metrics.cheapest_window(series, 3)
    if not pd.isna(start):
        st = start.tz_convert(TZ)
        lines.append(f"Beste moment om te laden: {DAY_NAMES[st.dayofweek]} {st.hour:02d}:00 tot {(st.hour + 3) % 24:02d}:00.")
    # 4. weekend note if weekend days are in the window and cheap
    wk = [d for d in days if pd.Timestamp(d["date"]).dayofweek >= 5]
    if wk and all(d["mean"] <= by_mean[len(by_mean) // 2]["mean"] for d in wk):
        lines.append("Het weekend is goedkoper dan de werkdagen: was en vaatwasser kunnen wachten tot dan.")
    # 5. how sure
    unsure = [name(d) for d in days if d.get("confidence") == "onzeker"]
    if unsure:
        lines.append(f"Vanaf {unsure[0]} is het nog een verwachting; kijk dan nog eens.")
    return {"generated_for": days[0]["date"], "lines": lines[:5], "text": " ".join(lines[:5])}



# D18: wat openbaar mag en wat achter de server blijft.
PUBLIC_KEYS = ("meta", "hours", "quarters", "windows", "days", "top_cheap", "top_expensive",
               "week_mean", "week_summary", "accuracy", "health")
# Van de trefzekerheid mag de app alles van onze eigen backtest zien; de meting tegenover
# WattWanneer (track) niet. Deze velden van de live meting zijn onze eigen cijfers.
LIVE_KEYS = ("mae", "bias", "within5", "bullseye", "bullseye_1h", "window_cost", "n_hours")


def live_summary(track_doc: dict | None, period: str = "30_schoon") -> dict | None:
    """Onze eigen live trefzekerheid in een paar getallen, voor Meer en de Veelgestelde vragen."""
    if not track_doc:
        return None
    side = (track_doc.get("periods") or {}).get(period, {}).get("ours") or track_doc.get("ours")
    if not side:
        return None
    head = side.get("headline") or {}
    out = {k: head[k] for k in LIVE_KEYS if head.get(k) is not None}
    if not out:
        return None
    out["days"] = side.get("days")
    out["period"] = period
    return out


def public_health(health: dict) -> dict:
    """Korte gezondheidssamenvatting voor de openbare forecast.json: geen controledetails."""
    checks = health.get("checks") or {}
    out = {k: health[k] for k in ("ok", "generated_at", "anchor_day", "tomorrow_published",
                                  "duration_s", "forecast_hours", "price_source", "price_license",
                                  "failed_check") if health.get(k) is not None}
    out["failed"] = sorted(k for k, v in checks.items() if not v.get("ok"))
    return out


def bias_enabled() -> bool:
    """De bias-laag staat uit tenzij WATT_BIAS=on (besluit 10 dec 2026, Modelrapport aanvulling 3.7)."""
    return os.environ.get("WATT_BIAS", "off").lower() == "on"


# Controles die mogen falen zonder melding: optioneel zonder sleutel, of informatief.
QUIET_CHECKS = {"entsoe", "price_source"}


def optional_failures(health: dict) -> list[str]:
    """Namen van falende controles die de run niet stoppen maar wel aandacht vragen."""
    return sorted(k for k, v in health.get("checks", {}).items() if not v.get("ok") and k not in QUIET_CHECKS)


def split_result(result: dict, track_doc: dict | None) -> tuple[dict, dict]:
    """(openbaar, intern). Het interne bestand draagt zelf genoeg meta om los te lezen."""
    public = {k: result[k] for k in PUBLIC_KEYS if k in result}
    public["health"] = public_health(result.get("health") or {})
    intern = {
        "meta": result.get("meta", {}),
        "health": result.get("health", {}),
        "accuracy": result.get("accuracy"),
        "track": track_doc,
    }
    return public, intern


def _hours_series(hours):
    """Prices indexed by a tz-aware DatetimeIndex. Parsing via UTC keeps the index a
    DatetimeIndex across the DST switch, where +02:00 and +01:00 offsets are mixed."""
    idx = pd.to_datetime([h["time"] for h in hours], utc=True).tz_convert(TZ)
    return pd.Series([h["price"] for h in hours], index=idx).sort_index()

def run(retrain: bool = True) -> dict:
    OUT.mkdir(exist_ok=True)
    t0 = pd.Timestamp.now(tz="UTC")
    health = {"checks": {}, "ok": True}

    def check(name, fn, required=True):
        try:
            v = fn()
            health["checks"][name] = {"ok": True, "info": v}
            return True
        except Exception as e:  # noqa: BLE001
            health["checks"][name] = {"ok": False, "error": str(e)[:300]}
            if required:
                # Leave a trace for /intern even though no forecast is written this run.
                health["ok"] = False
                health["generated_at"] = pd.Timestamp.now(tz=TZ).isoformat()
                health["failed_check"] = name
                (OUT / "health.json").write_text(json.dumps(health, indent=1, ensure_ascii=False))
                raise
            return False

    prices = data.load_prices()
    check("prices_epex", lambda: f"laatste uur {prices.index.max().tz_convert(TZ).isoformat()}")

    def prices_complete():
        gaps = data.price_gaps(prices, days=30)
        if len(gaps):
            # A missing day makes the lag features unreliable; better no new forecast than a wrong one.
            raise RuntimeError(f"{len(gaps)} uur ontbreekt ({gaps.min().tz_convert(TZ):%d-%m %H:%M} .. {gaps.max().tz_convert(TZ):%d-%m %H:%M})")
        return "geen gaten in de laatste 30 dagen"
    check("prices_complete", prices_complete)

    def prices_quarters():
        # Kwartierarchief sinds 1 okt 2025 (prices_nl_15min.parquet). Niet nodig voor de voorspelling,
        # dus een fout hier stopt de run niet; wel zichtbaar op /intern.
        q = data.load_quarters()
        gaps = data.quarter_gaps(q)
        if len(gaps):
            raise RuntimeError(f"{len(gaps)} kwartieren ontbreken ({gaps.min().tz_convert(TZ):%d-%m %H:%M} .. {gaps.max().tz_convert(TZ):%d-%m %H:%M})")
        return f"{len(q)} kwartieren, tot {q.index.max().tz_convert(TZ):%d-%m %H:%M}"
    check("prices_quarters", prices_quarters, required=False)
    # Bronbewaking (backlog D6): welke prijsbron deze run gebruikte en onder welke licentie.
    ps = data.PRICE_SOURCE
    bron = {"energy-charts": "energy-charts (Fraunhofer ISE)", "energyzero": "EnergyZero (terugval)", "entsoe": "ENTSO-E Transparency Platform (terugval)"}.get(ps["primary"] or "", "onbekend")
    health["checks"]["price_source"] = {
        "ok": ps["primary"] == "energy-charts",
        "info": bron + (f"; aanvulling {ps['topup']}" if ps["topup"] else "") + (f"; fouten: {' | '.join(ps['errors'])}" if ps["errors"] else ""),
    }
    health["price_source"] = ps["primary"]
    health["price_license"] = ps["license"]
    era5 = data.load_weather()
    check("weather_archive", lambda: f"tot {era5.index.max().date().isoformat()}")
    weather = live_weather(era5)
    check("weather_forecast", lambda: f"tot {weather.index.max().tz_convert(TZ).date().isoformat()}")
    anchor = last_full_day(prices)
    log.info("anchor day (last fully known): %s", anchor.date())
    tomorrow = tomorrow_nl()
    health["tomorrow_published"] = bool(anchor.date() >= tomorrow)

    model = ForecastModel(TrainConfig())
    if os.environ.get("ENTSOE_TOKEN"):
        from . import entsoe
        try:
            model.fundamentals = entsoe.load_fundamentals()
            log.info("ENTSO-E fundamentals loaded through %s", model.fundamentals.index.max())
        except Exception as e:  # noqa: BLE001
            log.warning("ENTSO-E unavailable, continuing without: %s", e)
    evaluate = os.environ.get("WATT_EVALUATE", "1") != "0"
    model.fit(prices, era5, end=prices.index.max(), evaluate=evaluate)
    if not evaluate and (OUT / "metrics.json").exists():
        # Use the last full backtest for the accuracy figures instead of a per-run holdout.
        model.holdout_mae = {int(k): v["mae"] for k, v in json.loads((OUT / "metrics.json").read_text())["by_horizon"].items()}
    fc = model.forecast_week(prices, weather, anchor)

    # Bias-laag: sinds 10 dec 2026 standaard uit. Over 5 okt t/m 9 dec gaf hij geen lagere fout en
    # wel meer uren met meer dan 10 ct afwijking (live D-1: 65 zonder, 77 met), en na 3 en 4 dec telde
    # hij een week lang tot 5 ct op (Modelrapport aanvulling 3.7). De historie blijft beide kolommen
    # vullen; met de laag uit zijn ze gelijk. Terugzetten: WATT_BIAS=on.
    bias = BiasCorrector(OUT / "forecast_history.parquet")
    fc["raw"] = fc["forecast"]
    if bias_enabled():
        fc["forecast"] = bias.apply(fc["forecast"], prices)
    health["checks"]["bias_layer"] = {"ok": True, "info": "aan (WATT_BIAS=on)" if bias_enabled() else "uit"}
    bias.record(fc, anchor, prices_complete=health["checks"].get("prices_complete", {}).get("ok", True))

    # Hybride voorspelling in de schaduw (hybride.py): uitrekenen en bewaren, niet publiceren.
    # Mag de run nooit stoppen; een fout komt als waarschuwing in health.json.
    if os.environ.get("WATT_SCHADUW", "1") != "0":
        from . import hybride
        check("hybride_schaduw", lambda: hybride.run(prices, era5, weather, anchor, fc[["raw", "horizon"]].rename(columns={"raw": "forecast"}),
                                                     model.fundamentals), required=False)

    now = pd.Timestamp.now(tz="UTC").floor("h")
    known = prices[prices.index >= now.tz_convert(TZ).normalize().tz_convert("UTC")]
    hours = []
    for t, v in known.items():
        hours.append({"time": t.tz_convert(TZ).isoformat(), "price": round(float(v), 5), "source": "epex", "horizon": 0})
    for t, r in fc.iterrows():
        if t in known.index:
            continue
        band = DEFAULT_BAND[int(r["horizon"])]
        hours.append({"time": t.tz_convert(TZ).isoformat(), "price": round(float(r["forecast"]), 5), "source": "forecast",
                      "horizon": int(r["horizon"]), "low": round(float(r["forecast"] - band), 5), "high": round(float(r["forecast"] + band), 5)})
    series = _hours_series(hours)
    series = series[series.index >= now.tz_convert(TZ)]
    windows = {}
    for n in WINDOWS:
        start, mean = metrics.cheapest_window(series, n)
        if pd.isna(start):
            continue
        windows[str(n)] = {"start": start.isoformat(), "end": (start + pd.Timedelta(hours=n)).isoformat(), "mean_price": round(mean, 4)}
    # Whole days (today's past hours included) for the explanations, so "vanochtend" keeps a sentence.
    full = _hours_series(hours)
    days = []
    for day, g in series.groupby(series.index.normalize()):
        s3, m3 = metrics.cheapest_window(g, 3)
        whole = full[full.index.normalize() == day].tz_convert("UTC")
        day_hours = [h for h in hours if h["time"].startswith(day.date().isoformat())]
        days.append({"date": day.date().isoformat(), "mean": round(float(g.mean()), 4), "min": round(float(g.min()), 4),
                     "max": round(float(g.max()), 4), "cheapest_3h_start": s3.isoformat() if not pd.isna(s3) else None,
                     "explanation": explain(g.tz_convert("UTC"), weather),
                     "parts": explain_parts(whole, weather),
                     "confidence": confidence(day_hours)})
    # Quarter-hour prices for today and tomorrow (advanced planner); never fatal.
    quarters = []
    try:
        q = data.fetch_quarters(pd.Timestamp.now(tz=TZ).date(), pd.Timestamp.now(tz=TZ).date() + dt.timedelta(days=2))
        q = q[q.index >= now.tz_convert(TZ).normalize().tz_convert("UTC")]
        # 21 nov 2026: energy-charts gaf de kwartieren van vandaag als null terug. Die werden NaN, en
        # NaN is geen JSON: de Vercel-functies die forecast.json importeren gaven allemaal HTTP 500.
        q = q.dropna()
        quarters = [{"time": t.tz_convert(TZ).isoformat(), "price": round(float(v), 5)} for t, v in q.items()]
    except Exception as e:  # noqa: BLE001
        log.warning("quarters unavailable: %s", e)
    result = {
        "meta": {"generated_at": pd.Timestamp.now(tz=TZ).isoformat(), "anchor_day": anchor.date().isoformat(),
                 "holdout_mae": {str(k): round(v, 4) for k, v in model.holdout_mae.items()},
                 "unit": "EUR/kWh", "price_basis": "EPEX day-ahead NL, kaal (excl. belasting, opslag, btw)",
                 "price_source": ps["primary"], "price_license": ps["license"]},
        "hours": hours, "quarters": quarters, "windows": windows, "days": days,
        "top_cheap": [{"time": t.isoformat(), "price": round(float(v), 4)} for t, v in series.nsmallest(5).items()],
        "top_expensive": [{"time": t.isoformat(), "price": round(float(v), 4)} for t, v in series.nlargest(5).items()],
        "week_mean": round(float(series.mean()), 4),
        "week_summary": week_summary(days, series),
    }
    # Backtest accuracy for the app (backlog 15): out/metrics.json, refreshed by hand after each backtest.
    if (OUT / "metrics.json").exists():
        try:
            result["accuracy"] = json.loads((OUT / "metrics.json").read_text())
        except Exception as e:  # noqa: BLE001
            log.warning("metrics.json unreadable: %s", e)
    # Live track record vs WattWanneer (never fatal) and health summary. D18: blijft intern.
    from . import track
    track_doc = None
    try:
        track_doc = track.build(prices)
        (OUT / "track.json").write_text(json.dumps(track_doc, indent=1, ensure_ascii=False))
        health["checks"]["track"] = {"ok": True, "info": f"{track_doc['ours']['n_hours']} live uren gescoord"}
        ww = track_doc.get("ww_snapshot") or {}
        health["checks"]["wattwanneer_snapshot"] = (
            {"ok": True, "info": f"uit: geen toestemming (competitors.py); laatste bestand {ww.get('last')}"} if ww.get("disabled")
            else {"ok": True, "info": f"{ww.get('files')} bestanden, laatste {ww.get('last')}"} if ww.get("ok")
            else {"ok": False, "error": f"{ww.get('error')}; laatste bestand {ww.get('last')}"})
    except Exception as e:  # noqa: BLE001
        health["checks"]["track"] = {"ok": False, "error": str(e)[:300]}
    # Onze eigen live cijfers mogen mee in de openbare trefzekerheid (backlog 15 en Meer).
    live = live_summary(track_doc)
    if live and isinstance(result.get("accuracy"), dict):
        result["accuracy"]["live"] = live
    health["checks"]["entsoe"] = {"ok": model.fundamentals is not None, "info": "geladen" if model.fundamentals is not None else "geen token of niet bereikbaar (optioneel)"}
    # NED snapshot (backlog D2): one file per day so a fair backtest is possible later; never fatal.
    if os.environ.get("NED_API_KEY"):
        from . import ned
        check("ned_snapshot", lambda: f"t/m {ned.snapshot()['through'][:10]}", required=False)
    else:
        health["checks"]["ned_snapshot"] = {"ok": True, "info": "geen NED_API_KEY (optioneel)"}
    health["generated_at"] = result["meta"]["generated_at"]
    health["anchor_day"] = anchor.date().isoformat()
    health["duration_s"] = round((pd.Timestamp.now(tz="UTC") - t0).total_seconds())
    health["forecast_hours"] = len(hours)
    result["health"] = health

    # D28: uitkomst controleren vóór publicatie. Faalt een controle, dan schrijven we geen nieuwe
    # forecast.json: de vorige blijft staan, de run faalt en er gaat een melding uit.
    previous = None
    if (OUT / "forecast.json").exists():
        try:
            previous = json.loads((OUT / "forecast.json").read_text())
        except Exception as e:  # noqa: BLE001
            log.warning("vorige forecast.json onleesbaar: %s", e)
    problems = sanity.check(result, prices, previous) if sanity.enabled() else []
    if problems:
        health["ok"] = False
        health["failed_check"] = "forecast_sane"
        health["checks"]["forecast_sane"] = {"ok": False, "error": " | ".join(problems)[:300]}
        (OUT / "health.json").write_text(json.dumps(health, indent=1, ensure_ascii=False))
        gen = previous.get("meta", {}).get("generated_at") if previous else None
        notify.alert(
            "WattNu: voorspelling niet gepubliceerd",
            "De uitkomst van het model is niet gepubliceerd (D28). "
            + " | ".join(problems)
            + (f"\nDe vorige voorspelling van {gen} blijft staan." if gen else "\nEr staat geen vorige voorspelling.")
            + "\nKijk op /intern. Moet de run toch door: WATT_SANITY=off.",
        )
        raise RuntimeError("uitkomst afgekeurd (D28): " + " | ".join(problems))
    health["checks"]["forecast_sane"] = {
        "ok": True,
        "info": "aan" if sanity.enabled() else "overgeslagen (WATT_SANITY=off)",
    }

    # Controles die de voorspelling niet tegenhouden (snapshots, kwartierarchief) vielen tot
    # 4 dec 2026 stil uit: health.ok bleef true en niemand zag het. Nu: een lijst in health.json
    # en één melding per dag, bij de middagrun.
    health["warnings"] = optional_failures(health)
    if health["warnings"] and run_slot() == "middag":
        notify.alert(
            "Modelrun: controle faalt",
            "De voorspelling is gepubliceerd, maar deze controles falen: "
            + " | ".join(f"{k}: {health['checks'][k].get('error', '')}" for k in health["warnings"])
            + "\nKijk op /intern.",
            priority="default",
        )

    public, intern = split_result(result, track_doc)
    # allow_nan=False: liever een mislukte run (vorige forecast.json blijft staan) dan ongeldige JSON
    # die de hele API platlegt. Eerst alles serialiseren, dan pas schrijven.
    blobs = {name: json.dumps(doc, indent=1, ensure_ascii=False, allow_nan=False)
             for name, doc in (("health.json", health), ("forecast.json", public), ("forecast-intern.json", intern))}
    for name, blob in blobs.items():
        (OUT / name).write_text(blob)
    log.info("wrote %s (%d hours, cheapest 3h: %s) + forecast-intern.json", OUT / "forecast.json", len(hours), windows.get("3"))
    return result


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    run()
