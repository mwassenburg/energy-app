"""Where does the model miss? Breakdown of a backtest frame (backtest.run output) per horizon,
month, hour of day and weather type, with bias separated from noise. Used by backtest.py's
report and by hand in a model session (see claude/model-analyse-15-okt-2026.md in the project).
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from . import metrics

TZ = "Europe/Amsterdam"


def _score(g: pd.DataFrame) -> dict | None:
    s = metrics.score(g["forecast"], g["actual"])
    if not s:
        return None
    return {"mae": s["mae"] * 100, "bias": s["bias"] * 100, "sd_err": float((g["forecast"] - g["actual"]).std() * 100),
            "bull": s["bullseye"], "bull_1h": s["bullseye_1h"], "kosten_ct": s["window_cost"] * 100, "n_days": s["n_days"]}


def table(bt: pd.DataFrame, by: str) -> pd.DataFrame:
    """Score per value of `by`, averaged over horizons (weighted by days) so that duplicate
    timestamps across horizons never end up in one metrics.score call."""
    out = {}
    for key, g0 in bt.groupby(by):
        accs = [r for _, g in g0.groupby("horizon") if (r := _score(g))]
        if not accs:
            continue
        w = np.array([a["n_days"] for a in accs], float)
        out[key] = {k: (int(w.sum()) if k == "n_days" else float(np.nansum([a[k] * wi for a, wi in zip(accs, w)]) / w.sum())) for k in accs[0]}
    return pd.DataFrame(out).T.round(2)


def weather_types(bt: pd.DataFrame, prev: pd.DataFrame) -> pd.DataFrame:
    """Add wind type (windstil <= 18 km/h, veel wind >= 33) and sun type (radiation relative to
    the surrounding two weeks) per target day from the lead-1 archived forecast."""
    bt = bt.copy()
    day = bt.index.tz_convert(TZ).normalize().tz_localize(None)
    wind = prev[[c for c in prev.columns if c.endswith("wind_speed_100m_previous_day1")]].mean(axis=1)
    rad = prev[[c for c in prev.columns if c.endswith("shortwave_radiation_previous_day1")]].mean(axis=1)
    dd = pd.DataFrame({"wind": wind, "rad": rad})
    dd = dd.groupby(dd.index.tz_convert(TZ).normalize().tz_localize(None)).mean()
    bt["wind"] = dd["wind"].reindex(day).values
    rad_rel = (dd["rad"] / dd["rad"].rolling(15, center=True, min_periods=5).median()).reindex(day).values
    bt["wtype"] = np.select([bt["wind"] >= 33, bt["wind"] <= 18], ["veel wind", "windstil"], "matig")
    bt["sun"] = np.where(rad_rel >= 1.15, "veel zon", np.where(rad_rel <= 0.8, "bewolkt", "normaal"))
    return bt


def report(bt: pd.DataFrame, prev: pd.DataFrame | None = None) -> str:
    bt = bt.dropna(subset=["actual"]).copy()
    bt["err"] = bt["forecast"] - bt["actual"]
    local = bt.index.tz_convert(TZ)
    bt["hour"], bt["month"] = local.hour, local.month
    pd.set_option("display.width", 240)
    parts = ["=== per horizon ===", table(bt, "horizon").to_string(),
             "\n=== per maand, dag +1 t/m +3 ===", table(bt[bt["horizon"] <= 3], "month").to_string()]
    if prev is None:
        try:
            from .backtest import load_prev_runs
            prev = load_prev_runs()
        except Exception:  # noqa: BLE001
            prev = None
    if prev is not None:
        bw = weather_types(bt, prev)
        parts += ["\n=== per weertype (wind), dag +1 t/m +3 ===", table(bw[bw["horizon"] <= 3], "wtype").to_string(),
                  "\n=== per zon, dag +1 t/m +3 ===", table(bw[bw["horizon"] <= 3], "sun").to_string(),
                  "\n=== bias (ct) per uur, per weertype, dag +1 t/m +3 ===",
                  (bw[bw["horizon"] <= 3].pivot_table(index="wtype", columns="hour", values="err", aggfunc="mean") * 100).round(1).to_string()]
    parts += ["\n=== bias (ct) per uur van de dag, per horizon ===",
              (bt.pivot_table(index="hour", columns="horizon", values="err", aggfunc="mean") * 100).round(1).T.to_string()]
    # bias versus noise: how much MAE an oracle correction would remove
    b = bt[bt["horizon"] <= 3].copy()
    b["c_hour"] = b.groupby(["horizon", "hour"])["err"].transform("mean")
    b["c_day"] = b.groupby(["horizon", b.index.tz_convert(TZ).normalize()])["err"].transform("mean")
    parts.append("\nMAE dag +1 t/m +3: %.2f ct; na perfecte bias per uur: %.2f ct; na perfect dagniveau: %.2f ct"
                 % (b["err"].abs().mean() * 100, (b["err"] - b["c_hour"]).abs().mean() * 100, (b["err"] - b["c_day"]).abs().mean() * 100))
    return "\n".join(parts)
