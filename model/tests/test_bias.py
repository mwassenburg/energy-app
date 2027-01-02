"""D22: regressietests voor de zelfcorrectie (BiasCorrector).

Deze laag trekt elke run de gemiddelde fout van de afgelopen week van de voorspelling af. Staat er
een fout in, dan schuift de hele voorspelling systematisch op zonder dat er iets omvalt. Daarom:
de richting van de correctie, de begrenzing, de krimp bij weinig waarnemingen, en dat er zonder
historie niets gebeurt.
"""
import pandas as pd
import pytest

from wattmodel.bias import BiasCorrector, day_type, latest_runs, record_slot, run_slot

TZ = "Europe/Amsterdam"


def idx(day: str, n: int = 24, start_hour: int = 0) -> pd.DatetimeIndex:
    return pd.date_range(pd.Timestamp(f"{day} {start_hour:02d}:00", tz=TZ), periods=n, freq="h").tz_convert("UTC")


def history(days: list[str], forecast: float, horizon: int = 1) -> pd.DataFrame:
    rows = []
    for d in days:
        i = idx(d)
        rows.append(pd.DataFrame({"forecast": forecast, "horizon": horizon, "forecast_raw": forecast}, index=i))
    h = pd.concat(rows)
    h.index.name = "time"
    return h


def test_dagtype_weekend_en_feestdag():
    assert day_type(idx("2026-06-06", 1))[0] == "off"   # zaterdag
    assert day_type(idx("2026-06-08", 1))[0] == "work"  # maandag
    assert day_type(idx("2026-12-25", 1))[0] == "off"   # eerste kerstdag


def test_correctie_trekt_de_fout_eraf(tmp_path):
    """Wij voorspelden 7 dagen lang 0,20 terwijl het 0,10 was: de nieuwe voorspelling gaat omlaag."""
    dagen = [f"2026-06-{d:02d}" for d in range(1, 8)]
    bc = BiasCorrector(tmp_path / "h.parquet")
    bc.history = history(dagen, forecast=0.20)
    prices = pd.Series(0.10, index=bc.history.index)

    toekomst = pd.Series(0.20, index=idx("2026-06-08"))
    out = bc.apply(toekomst, prices)
    # fout +0,10, ruim boven max_shift 0,05, dus de correctie wordt afgetopt op 5 ct
    assert (out < toekomst).all()
    assert out.iloc[0] == pytest.approx(0.15, abs=1e-9)


def test_correctie_begrensd_op_max_shift(tmp_path):
    dagen = [f"2026-06-{d:02d}" for d in range(1, 8)]
    bc = BiasCorrector(tmp_path / "h.parquet", max_shift=0.02)
    bc.history = history(dagen, forecast=0.50)
    prices = pd.Series(0.10, index=bc.history.index)
    out = bc.apply(pd.Series(0.30, index=idx("2026-06-08")), prices)
    assert out.iloc[0] == pytest.approx(0.28, abs=1e-9)


def test_krimp_bij_weinig_waarnemingen(tmp_path):
    """Eén dag historie mag de voorspelling niet volledig verschuiven: n/(n+min_obs) = 1/4."""
    bc = BiasCorrector(tmp_path / "h.parquet", min_obs=3)
    bc.history = history(["2026-06-01"], forecast=0.18)
    prices = pd.Series(0.10, index=bc.history.index)
    out = bc.apply(pd.Series(0.20, index=idx("2026-06-02")), prices)
    # fout 0,08 -> 0,08 * 1/(1+3) = 0,02 correctie
    assert out.iloc[0] == pytest.approx(0.18, abs=1e-9)


def test_zonder_historie_geen_correctie(tmp_path):
    bc = BiasCorrector(tmp_path / "leeg.parquet")
    fc = pd.Series(0.20, index=idx("2026-06-08"))
    pd.testing.assert_series_equal(bc.apply(fc, pd.Series(dtype="float64")), fc)


def test_oude_dagen_vallen_buiten_de_terugblik(tmp_path):
    """Alleen de laatste `lookback_days` tellen: een fout van vorige maand mag niet meer meewegen."""
    bc = BiasCorrector(tmp_path / "h.parquet", lookback_days=7)
    oud = history([f"2026-05-{d:02d}" for d in range(1, 8)], forecast=0.50)
    nieuw = history([f"2026-06-{d:02d}" for d in range(1, 8)], forecast=0.10)
    bc.history = pd.concat([oud, nieuw])
    prices = pd.Series(0.10, index=bc.history.index)
    out = bc.apply(pd.Series(0.20, index=idx("2026-06-08")), prices)
    assert out.iloc[0] == pytest.approx(0.20, abs=1e-9)  # de recente week zat er niet naast


def test_latest_runs_houdt_de_nieuwste_rij(tmp_path):
    i = idx("2026-06-01", 3)
    a = pd.DataFrame({"forecast": 0.1, "horizon": 1, "run_at": pd.Timestamp("2026-05-31 06:00", tz="UTC")}, index=i)
    b = pd.DataFrame({"forecast": 0.2, "horizon": 1, "run_at": pd.Timestamp("2026-05-31 13:00", tz="UTC")}, index=i)
    h = pd.concat([a, b])
    h.index.name = "time"
    keep = latest_runs(h)
    assert len(keep) == 3
    assert (keep["forecast"] == 0.2).all()


def test_record_schrijft_en_houdt_de_slots_apart(tmp_path):
    """D10: de ochtend- en middagrun van dezelfde dag blijven naast elkaar staan."""
    path = tmp_path / "h.parquet"
    i = idx("2026-06-02", 3)
    fc = pd.DataFrame({"forecast": 0.2, "raw": 0.21, "horizon": 1}, index=i)

    import os
    os.environ["WATT_SLOT"] = "weather"
    BiasCorrector(path).record(fc, pd.Timestamp("2026-06-01"))
    os.environ["WATT_SLOT"] = "prices"
    bc = BiasCorrector(path)
    bc.record(fc.assign(forecast=0.3, raw=0.31), pd.Timestamp("2026-06-01"))
    del os.environ["WATT_SLOT"]

    saved = pd.read_parquet(path)
    assert len(saved) == 6                       # drie uren, twee slots
    assert set(saved["slot"]) == {"ochtend", "middag"} or set(saved["slot"]) == {"avond", "middag"}
    assert set(saved.columns) >= {"forecast_raw", "forecast", "horizon", "anchor_day", "prices_complete", "run_at", "slot"}


@pytest.mark.parametrize("env, uur, verwacht", [
    ("prices", 13, "middag"),
    ("weather", 6, "ochtend"),
    ("weather", 18, "avond"),
    ("", 9, "ochtend"),
    ("", 14, "middag"),
    ("", 20, "avond"),
    ("reserve", 11, "reserve"),     # 15 dec 2026: een dag te late reserve kreeg op de klok "middag"
    ("reserve", 7, "reserve"),
    ("manual", 14, "middag"),
])
def test_run_slot(env, uur, verwacht, monkeypatch):
    monkeypatch.setenv("WATT_SLOT", env)
    now = pd.Timestamp(f"2026-06-01 {uur:02d}:00", tz=TZ)
    assert run_slot(now) == verwacht


@pytest.mark.parametrize("env, moment, anker, verwacht", [
    ("prices", "2026-12-23 13:16", "2026-12-24", "middag"),          # prijzen van morgen binnen
    ("prices", "2026-12-23 13:16", "2026-12-23", "zonder_prijzen"),  # 23 dec 2026: nog niet binnen
    ("safety-net", "2026-12-18 15:21", "2026-12-18", "zonder_prijzen"),
    ("weather", "2026-12-23 18:38", "2026-12-23", "zonder_prijzen"),  # ook de avondrun
    ("weather", "2026-12-23 06:38", "2026-12-23", "ochtend"),         # 's ochtends is ankerdag vandaag normaal
    ("reserve", "2026-12-15 11:12", "2026-12-15", "reserve"),
])
def test_record_slot(env, moment, anker, verwacht, monkeypatch):
    monkeypatch.setenv("WATT_SLOT", env)
    assert record_slot(pd.Timestamp(anker), pd.Timestamp(moment, tz=TZ)) == verwacht
