"""Export en meldingen voor het dashboard (Claude-artefact "Stroomsignaal dashboard").

Geen onderdeel van het model: dit leest alleen wat de dagelijkse run al heeft weggeschreven
(forecast_history.parquet, prices_nl.parquet, entsoe_fundamentals.parquet) en de snapshots van
concurrenten, en schrijft daar platte bestanden van in out/dashboard/. Het dashboard leest die.

    python -m wattmodel.dashboard snapshot   14:00  voorspellingen van concurrenten bewaren
    python -m wattmodel.dashboard check      14:30  herkansing, controle per concurrent, meldingen
    python -m wattmodel.dashboard build      na elke modelrun: bestanden verversen, modelfout melden

Alle prijzen: kale EPEX day-ahead NL in ct/kWh. Een lege cel is een gat; er wordt niets opgevuld.
D-n is de voorspelling "n dagen vooruit" (dag +n in het modelrapport) uit de run van 13:10
(slot middag); voor concurrenten uit de snapshot van 14:00 op dezelfde dag, zie competitors.py.
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import sys
from pathlib import Path

import pandas as pd

from . import bouwstenen, competitors
from .data import DATA_DIR
from .notify import alert

log = logging.getLogger(__name__)
TZ = "Europe/Amsterdam"
OUT = Path(__file__).resolve().parents[2] / "out"
DASH = OUT / "dashboard"
HORIZONS = range(1, 8)
MODEL_DAYS = 60          # grafiek 1: zoveel dagen terug in het bestand
COMPARE_DAYS = 45        # grafiek 2
ERROR_CT = 10.0          # melding "grote modelfout" boven deze afwijking (ct/kWh)
ERROR_WINDOW_H = 48
CHECK_FROM = dt.time(14, 30)


def _iso(t: pd.Timestamp) -> str:
    return t.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%SZ")


def _read(path: Path) -> pd.DataFrame | None:
    return pd.read_parquet(path) if path.exists() else None


def prices_ct() -> pd.Series:
    df = _read(DATA_DIR / "prices_nl.parquet")
    if df is None:
        return pd.Series(dtype="float64")
    return (df["price"] * 100).dropna().sort_index()


def middag_runs() -> pd.DataFrame:
    """De runs van 13:10 uit de voorspelhistorie. Lang formaat, prijzen in ct/kWh."""
    h = _read(OUT / "forecast_history.parquet")
    if h is None:
        return pd.DataFrame(columns=["time", "horizon", "p", "p_raw", "run_at"])
    m = h[h["slot"] == "middag"].reset_index()
    return pd.DataFrame({"time": m["time"], "horizon": m["horizon"].astype(int), "p": m["forecast"] * 100,
                         "p_raw": m["forecast_raw"] * 100, "run_at": m["run_at"]})


def residual_load_de() -> pd.Series:
    """Duitse residuele last in GW (day-ahead verwachting ENTSO-E), zelfde som als merit.frame."""
    f = _read(DATA_DIR / "entsoe_fundamentals.parquet")
    if f is None:
        return pd.Series(dtype="float64")
    f = f / 1000
    return (f["load_fc_de"] - f["wind_on_fc_de"] - f["wind_off_fc_de"] - f["solar_fc_de"].fillna(0)).dropna()


# --- grafiek 1 ----------------------------------------------------------------------------------

def model_table(now: pd.Timestamp, days: int = MODEL_DAYS) -> pd.DataFrame:
    """Per uur: werkelijk en d1..d7 (ct/kWh) plus de Duitse residuele last. Elk uur van het venster
    staat erin, ook als er niets voor bekend is: dan blijven de cellen leeg."""
    runs, actual = middag_runs(), prices_ct()
    wide = runs.pivot_table(index="time", columns="horizon", values="p", aggfunc="last")
    wide = wide.reindex(columns=list(HORIZONS))
    wide.columns = [f"d{n}" for n in HORIZONS]
    start = (now.tz_convert(TZ).normalize() - pd.Timedelta(days=days)).tz_convert("UTC")
    ends = [t for t in (wide.index.max() if len(wide) else None, actual.index.max() if len(actual) else None) if t is not None]
    end = max(ends) if ends else now.tz_convert("UTC").floor("h")
    idx = pd.date_range(start, end, freq="h", name="tijd")
    out = pd.DataFrame({"werkelijk": actual.reindex(idx)}, index=idx).join(wide.reindex(idx))
    out["residuele_last_de_gw"] = residual_load_de().reindex(idx)
    return out.round(2)


# --- grafiek 2 ----------------------------------------------------------------------------------

def compare_table(now: pd.Timestamp, days: int = COMPARE_DAYS) -> pd.DataFrame:
    """Per uur en per horizon één rij, met per partij de gepubliceerde (gecorrigeerde) prijs en,
    waar de partij die geeft, de ongecorrigeerde prijs in een eigen kolom."""
    today = now.tz_convert(TZ).date()
    ours = middag_runs()[["time", "horizon", "p", "p_raw"]].assign(party="stroomsignaal")
    comp = competitors.frame(days_back=days, today=today)
    comp = comp.assign(p=comp["p"] * 100, p_raw=comp["p_raw"] * 100)
    both = pd.concat([ours, comp], ignore_index=True)
    start = (now.tz_convert(TZ).normalize() - pd.Timedelta(days=days)).tz_convert("UTC")
    both = both[both["time"] >= start]
    parties = ["stroomsignaal"] + competitors.enabled()
    cols = {}
    for party in parties:
        sub = both[both["party"] == party].set_index(["time", "horizon"])
        sub = sub[~sub.index.duplicated(keep="last")]
        cols[party] = sub["p"]
        if sub["p_raw"].notna().any():
            cols[f"{party}_ongecorrigeerd"] = sub["p_raw"]
    out = pd.DataFrame(cols).dropna(how="all").round(2).sort_index()
    out.index.names = ["tijd", "horizon"]
    return out


# --- meldingen ----------------------------------------------------------------------------------

def check_day(now: pd.Timestamp) -> dt.date:
    """De dag waarvan de logging beoordeeld wordt: vandaag vanaf 14:30, daarvoor gisteren."""
    local = now.tz_convert(TZ)
    return local.date() if local.time() >= CHECK_FROM else local.date() - dt.timedelta(days=1)


def logging_alerts(now: pd.Timestamp) -> tuple[list[dict], dict]:
    day = check_day(now)
    # Dagen van voor de eerste poging tellen niet: toen bestond de logging nog niet.
    logdir = competitors.COMP_DIR / "_log"
    started = min((f.stem for f in logdir.glob("*.json")), default=None) if logdir.exists() else None
    if started is None or day.isoformat() < started:
        return [], {"dag": day.isoformat(), "gestart": started, "partijen": {}}
    results = competitors.check(day)
    alerts = []
    for key, r in results.items():
        if r["ok"]:
            continue
        alerts.append({
            "id": f"logging:{day.isoformat()}:{key}:{r['problem']}", "soort": "logging", "partij": r["name"],
            "titel": f"Logging {r['name']}: snapshot van {day:%d-%m} {r['problem']}",
            "tekst": r["detail"].strip(),
        })
    return alerts, {"dag": day.isoformat(), "gestart": started, "partijen": results}


def _spans(hours: list[pd.Timestamp]) -> str:
    """Aaneengesloten uren samenvatten: 'do 3 dec 17:00 tot 20:00'."""
    out, start, prev = [], None, None
    for t in sorted(hours) + [None]:
        if start is None:
            start = prev = t
            continue
        if t is not None and t - prev == pd.Timedelta(hours=1):
            prev = t
            continue
        a, b = start.tz_convert(TZ), (prev + pd.Timedelta(hours=1)).tz_convert(TZ)
        out.append(f"{a:%d-%m %H:%M} tot {b:%H:%M}")
        start = prev = t
    return ", ".join(out)


def model_error_alert(table: pd.DataFrame, now: pd.Timestamp) -> tuple[list[dict], list[dict]]:
    """Uren in de laatste 48 uur waarin D-1 of D-2 meer dan 10 ct/kWh naast de werkelijke prijs zat."""
    since = now.tz_convert("UTC") - pd.Timedelta(hours=ERROR_WINDOW_H)
    w = table[(table.index > since) & (table.index <= now.tz_convert("UTC"))].dropna(subset=["werkelijk"])
    e1, e2 = (w["d1"] - w["werkelijk"]).abs(), (w["d2"] - w["werkelijk"]).abs()
    hit = w[(e1 > ERROR_CT) | (e2 > ERROR_CT)]
    hours = []
    for t, r in hit.iterrows():
        hours.append({"tijd": _iso(t), "werkelijk": r["werkelijk"],
                      "d1": None if pd.isna(r["d1"]) else r["d1"], "d2": None if pd.isna(r["d2"]) else r["d2"],
                      "residuele_last_de_gw": None if pd.isna(r["residuele_last_de_gw"]) else round(float(r["residuele_last_de_gw"]), 1)})
    if not hours:
        return [], hours
    worst = max(hours, key=lambda h: max(abs((h["d1"] or h["werkelijk"]) - h["werkelijk"]), abs((h["d2"] or h["werkelijk"]) - h["werkelijk"])))
    rl = "onbekend" if worst["residuele_last_de_gw"] is None else f"{worst['residuele_last_de_gw']:.1f} GW"
    fmt = lambda v: "geen" if v is None else f"{v:.1f}"  # noqa: E731
    tekst = (f"{len(hours)} uur met meer dan {ERROR_CT:.0f} ct/kWh afwijking: {_spans(list(hit.index))}. "
             f"Grootste: {pd.Timestamp(worst['tijd']).tz_convert(TZ):%d-%m %H:%M}, werkelijk {worst['werkelijk']:.1f} ct, "
             f"D-1 {fmt(worst['d1'])} ct, D-2 {fmt(worst['d2'])} ct, Duitse residuele last {rl}.")
    return [{"id": "modelfout:" + hours[-1]["tijd"], "soort": "modelfout",
             "titel": "Grote modelfout in de laatste 48 uur", "tekst": tekst}], hours


def staleness_alerts(table: pd.DataFrame, now: pd.Timestamp) -> list[dict]:
    """Brondata die achterloopt: geen run van 13:10 of geen veilingprijs waar die er hoort te zijn."""
    local, alerts = now.tz_convert(TZ), []
    runs = middag_runs()
    last_run = runs["run_at"].max() if len(runs) else None
    # De run van 13:10 hoort er om 14:30 te zijn; daarvoor is die van gisteren de laatste.
    due = local.normalize() + pd.Timedelta(hours=13, minutes=10)
    if local.time() < CHECK_FROM:
        due -= pd.Timedelta(days=1)
    if last_run is None or last_run.tz_convert(TZ) < due - pd.Timedelta(hours=3):
        seen = "nooit" if last_run is None else f"{last_run.tz_convert(TZ):%d-%m %H:%M}"
        alerts.append({"id": f"verouderd:model:{due:%Y-%m-%d}", "soort": "verouderd",
                       "titel": "Modelrun van 13:10 ontbreekt",
                       "tekst": f"De laatste run van 13:10 in de voorspelhistorie is van {seen}. D-1 tot en met D-7 lopen dus achter."})
    known = table["werkelijk"].dropna()
    last_price = known.index.max() if len(known) else None
    if last_price is None or last_price < now.tz_convert("UTC").floor("h") - pd.Timedelta(hours=2):
        seen = "nooit" if last_price is None else f"{last_price.tz_convert(TZ):%d-%m %H:%M}"
        alerts.append({"id": f"verouderd:prijs:{local:%Y-%m-%d}", "soort": "verouderd",
                       "titel": "Werkelijke prijzen lopen achter",
                       "tekst": f"De laatste werkelijke prijs is van {seen}; daarna is de lijn een gat."})
    return alerts


# --- versturen ----------------------------------------------------------------------------------

def _sent() -> dict:
    p = DASH / "sent.json"
    return json.loads(p.read_text()) if p.exists() else {}


def send_new(alerts: list[dict], now: pd.Timestamp, kinds: tuple[str, ...]) -> list[str]:
    """Stuur elke melding één keer (ntfy, zelfde kanaal als de bronbewaking). Wat verstuurd is staat
    in sent.json; zonder ALERT_NTFY_TOPIC wordt alleen gelogd en niets als verstuurd genoteerd."""
    sent, done = _sent(), []
    for a in alerts:
        if a["soort"] not in kinds or a["id"] in sent:
            continue
        if alert(f"Stroomsignaal: {a['titel']}", a["tekst"] or a["titel"]):
            sent[a["id"]] = _iso(now)
            done.append(a["id"])
    cutoff = _iso(now - pd.Timedelta(days=14))
    sent = {k: v for k, v in sent.items() if v >= cutoff}
    DASH.mkdir(parents=True, exist_ok=True)
    (DASH / "sent.json").write_text(json.dumps(sent, indent=1))
    return done


# --- bouwen -------------------------------------------------------------------------------------

def _party_status(now: pd.Timestamp) -> list[dict]:
    out = [{"id": "stroomsignaal", "naam": "Stroomsignaal", "actief": True, "ons_model": True}]
    for key, src in competitors.SOURCES.items():
        d = competitors.COMP_DIR / key
        days = sorted(f.stem for f in d.glob("*.json")) if d.exists() else []
        out.append({"id": key, "naam": src["name"], "actief": src["enabled"], "reden": src.get("reason"),
                    "voorwaarden": src["terms"], "bron": src["url"], "snapshots": len(days),
                    "eerste_snapshot": days[0] if days else None, "laatste_snapshot": days[-1] if days else None})
    return out


def build(now: pd.Timestamp | None = None, send: tuple[str, ...] = ()) -> dict:
    now = now or pd.Timestamp.now(tz="UTC")
    DASH.mkdir(parents=True, exist_ok=True)
    model = model_table(now)
    model.to_csv(DASH / "model_uur.csv", date_format="%Y-%m-%dT%H:%M:%SZ")
    compare = compare_table(now)
    cmp_out = compare.reset_index()
    cmp_out["tijd"] = cmp_out["tijd"].dt.strftime("%Y-%m-%dT%H:%M:%SZ")
    cmp_out.to_csv(DASH / "concurrenten_uur.csv", index=False)

    log_alerts, logging_state = logging_alerts(now)
    err_alerts, err_hours = model_error_alert(model, now)
    alerts = staleness_alerts(model, now) + log_alerts + err_alerts
    sent = send_new(alerts, now, send) if send else []

    # Grafiek 3, 4 en 5. Een bron die faalt laat een gat; de fout komt als melding op het dashboard.
    try:
        blocks = bouwstenen.build(now)
        block_errors = blocks.get("fouten", {})
    except Exception as e:  # noqa: BLE001
        log.warning("bouwstenen mislukt: %s", e)
        blocks, block_errors = {}, {"bouwstenen": f"{type(e).__name__}: {e}"[:200]}
    for what, err in block_errors.items():
        alerts.append({"id": f"bron:{what}:{now:%Y-%m-%d}", "soort": "bron", "titel": f"Bron niet ververst: {what}",
                       "tekst": f"Dit deel van grafiek 3, 4 of 5 is niet ververst: het blijft leeg of op de laatste bekende waarde staan tot de volgende run. {err}"})

    runs = middag_runs()
    known = model["werkelijk"].dropna()
    status = {
        "generated_at": _iso(now),
        "meldingen": alerts,
        "verstuurd": sent,
        "logging": logging_state,
        "modelfout_uren": err_hours,
        "partijen": _party_status(now),
        "bronnen": {
            "werkelijk": {"bron": "EPEX day-ahead NL via energy-charts.info (Fraunhofer ISE), kaal, ct/kWh",
                          "laatste_waarde": _iso(known.index.max()) if len(known) else None},
            "model": {"bron": "Stroomsignaal-model, run van 13:10 (model/out/forecast_history.parquet)",
                      "laatste_run": _iso(runs["run_at"].max()) if len(runs) else None},
            "concurrenten": {"bron": "Eigen snapshot om 14:00 van wat elke partij publiceert (model/data/competitors)",
                             "laatste_snapshot": max((p["laatste_snapshot"] or "" for p in _party_status(now) if not p.get("ons_model")), default="") or None},
            "residuele_last_de": {"bron": "ENTSO-E day-ahead verwachting: vraag min wind en zon, Duitsland"},
            "bouwstenen": {"bron": "NL: NED (verwachting) en energy-charts.info (meting). DE: ENTSO-E t/m morgen, daarna eigen schatting uit Open-Meteo",
                           "ned_snapshot": blocks.get("ned_snapshot")},
            "brandstof": {"bron": "Yahoo Finance: TTF=F (ICE Endex TTF front month) en CO2.L (SparkChange Physical Carbon EUA ETC, volgt de EUA-spotprijs). Kolen: geen bron",
                          "laatste_slot": blocks.get("brandstof")},
            "merit": {"bron": "Opgesteld vermogen NL: energy-charts.info. Vraag, wind en zon: NED. Kosten: aannames op het dashboard"},
        },
    }
    (DASH / "status.json").write_text(json.dumps(status, indent=1, ensure_ascii=False, default=str))
    log.info("dashboard: %d uur model, %d rijen vergelijking, %d meldingen (%d verstuurd)",
             len(model), len(compare), len(alerts), len(sent))
    return status


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    step = (argv or sys.argv[1:] or ["build"])[0]
    now = pd.Timestamp.now(tz="UTC")
    if step == "snapshot":
        print(json.dumps(competitors.snapshot(now=now.tz_convert(TZ)), ensure_ascii=False))
        build(now)
    elif step == "check":
        # Eerst een herkansing voor wat om 14:00 mislukte, dan pas oordelen en melden.
        print(json.dumps(competitors.snapshot(now=now.tz_convert(TZ)), ensure_ascii=False))
        build(now, send=("logging", "verouderd", "modelfout"))
    elif step == "build":
        build(now, send=("modelfout",))
    else:
        print(f"onbekende stap: {step} (snapshot, check of build)", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
