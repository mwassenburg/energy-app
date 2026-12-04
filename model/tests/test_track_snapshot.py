import datetime as dt
import json

import pandas as pd
import pytest

from wattmodel import data, forecast, track

ROW = {"datetime": "2026-12-05 00:00", "predicted_price_eur_kwh": 0.21, "corrected_price_eur_kwh": 0.22,
       "source": "model", "generated_at": "20261204_1321"}


def test_ww_rows_leest_oude_lijst_en_nieuw_object():
    assert track.ww_rows([ROW]) == [ROW]
    assert track.ww_rows({"generated_at": "x", "forecast": [ROW]}) == [ROW]
    assert track.ww_rows({"meta": {"v": 2}, "data": {"hours": [ROW]}}) == [ROW]


def test_ww_rows_meldt_sleutels_bij_onbekend_formaat():
    with pytest.raises(ValueError, match="sleutels"):
        track.ww_rows({"a": 1, "b": "x"})


def test_slim_rows_bewaart_beide_prijzen():
    r = track.slim_rows([ROW])[0]
    assert r["p"] == 0.22 and r["p_raw"] == 0.21 and r["src"] == "model"


def test_snapshot_status(tmp_path, monkeypatch):
    monkeypatch.setattr(track, "WW_DIR", tmp_path)
    (tmp_path / "2026-11-26.json").write_text("[]")
    today = dt.date(2026, 12, 4)
    s = track.snapshot_status(None, today)
    assert s["ok"] is False and s["last"] == "2026-11-26"
    (tmp_path / "2026-12-04.json").write_text("[]")
    assert track.snapshot_status(None, today)["ok"] is True
    assert track.snapshot_status("TypeError: x", today)["ok"] is False


def test_optional_failures_negeert_stille_controles():
    h = {"checks": {"prices_quarters": {"ok": False, "error": "x"}, "entsoe": {"ok": False},
                    "wattwanneer_snapshot": {"ok": False, "error": "y"}, "track": {"ok": True}}}
    assert forecast.optional_failures(h) == ["prices_quarters", "wattwanneer_snapshot"]


def test_load_quarters_leest_bestand_zonder_kolomnaam(tmp_path, monkeypatch):
    i = pd.date_range("2025-09-30 22:00", periods=8, freq="15min", tz="UTC")
    pd.Series(0.1, index=i).to_frame().to_parquet(tmp_path / "prices_nl_15min.parquet")  # kolom heet 0
    monkeypatch.setattr(data, "DATA_DIR", tmp_path)
    monkeypatch.setattr(data, "fetch_quarters", lambda a, b: pd.Series(dtype="float64", name="price"))
    q = data.load_quarters()
    assert len(q) == 8 and q.name == "price"
    assert list(pd.read_parquet(tmp_path / "prices_nl_15min.parquet").columns) == ["price"]
