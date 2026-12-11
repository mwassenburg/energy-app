import datetime as dt
import json

import pandas as pd
import pytest

from wattmodel import competitors, data, forecast, track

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


@pytest.fixture
def ww_aan(monkeypatch):
    """Alsof er toestemming is: de schakelaar in competitors.py staat aan."""
    monkeypatch.setitem(competitors.SOURCES, "wattwanneer", {**competitors.SOURCES["wattwanneer"], "enabled": True})


def test_wattwanneer_staat_uit_en_wordt_niet_opgevraagd(tmp_path, monkeypatch):
    """Zonder toestemming gaat er geen enkele aanvraag naar wattwanneer.nl en staat er geen waarschuwing."""
    assert competitors.SOURCES["wattwanneer"]["enabled"] is False and track.ww_allowed() is False
    monkeypatch.setattr(track, "WW_DIR", tmp_path)
    (tmp_path / "2026-11-26.json").write_text("[]")

    def verboden(*a, **k):
        raise AssertionError(f"aanvraag naar buiten: {a}")
    monkeypatch.setattr(track.requests, "get", verboden)
    assert track.wattwanneer_self_reported() is None
    with pytest.raises(PermissionError):
        track.snapshot_wattwanneer()
    s = track.snapshot_status(None, dt.date(2026, 12, 11))
    assert s == {"ok": True, "disabled": True, "last": "2026-11-26", "files": 1}


def test_build_vraagt_niets_op_bij_wattwanneer(tmp_path, monkeypatch):
    monkeypatch.setattr(track, "WW_DIR", tmp_path)
    monkeypatch.setattr(track, "LOG", tmp_path / "track_log.csv")
    monkeypatch.setattr(track.requests, "get", lambda *a, **k: (_ for _ in ()).throw(AssertionError("aanvraag naar buiten")))
    leeg = {"days": 7, "by_horizon": {}, "n_hours": 0, "headline": None}
    monkeypatch.setattr(track, "ours", lambda prices, **k: dict(leeg))
    monkeypatch.setattr(track, "by_slot", lambda prices: {})
    i = pd.date_range("2026-12-01", periods=48, freq="h", tz="UTC")
    doc = track.build(pd.Series(0.2, index=i))
    assert doc["wattwanneer_self_reported"] is None and doc["ww_snapshot"]["disabled"] is True
    assert not list(tmp_path.glob("2026-12-*.json"))


def test_snapshot_status(tmp_path, monkeypatch, ww_aan):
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


def _ez_antwoord(dag_utc_start, n=96):
    t = pd.date_range(dag_utc_start, periods=n, freq="15min", tz="UTC")
    return {"base": [{"start": a.isoformat(), "end": (a + pd.Timedelta(minutes=15)).isoformat(),
                      "price": {"value": f"{0.1 + i / 1000:.5f}"}} for i, a in enumerate(t)]}


def test_fetch_quarters_energyzero_filtert_op_gevraagde_dagen(monkeypatch):
    # Eén vraag geeft drie dagen terug (dag ervoor, dag zelf, dag erna); alleen 21 nov blijft over.
    gevraagd = []
    def fake_get(url, params, **kw):
        gevraagd.append(params["date"])
        return _ez_antwoord("2026-11-19 23:00", n=288)
    monkeypatch.setattr(data, "_get", fake_get)
    s = data.fetch_quarters_energyzero(dt.date(2026, 11, 21), dt.date(2026, 11, 22))
    assert gevraagd == ["22-11-2026"]
    assert len(s) == 96 and s.name == "price"
    assert s.index.min() == pd.Timestamp("2026-11-20 23:00", tz="UTC")
    assert s.index.max() == pd.Timestamp("2026-11-21 22:45", tz="UTC")


def test_load_quarters_vult_gat_uit_energyzero(tmp_path, monkeypatch):
    # Archief 20 t/m 22 nov (Amsterdam) met 21 nov leeg, zoals in het echte archief tot 11 dec 2026.
    i = pd.date_range("2026-11-19 23:00", "2026-11-22 22:45", freq="15min", tz="UTC")
    i = i[(i < "2026-11-20 23:00") | (i >= "2026-11-21 23:00")]
    pd.Series(0.2, index=i, name="price").to_frame().to_parquet(tmp_path / "prices_nl_15min.parquet")
    monkeypatch.setattr(data, "DATA_DIR", tmp_path)
    monkeypatch.setattr(data, "QUARTERS_START", pd.Timestamp("2026-11-20", tz="Europe/Amsterdam"))
    monkeypatch.setattr(data, "fetch_quarters", lambda a, b: pd.Series(dtype="float64", name="price"))
    monkeypatch.setattr(data, "_get", lambda url, params, **kw: _ez_antwoord("2026-11-19 23:00", n=288))
    monkeypatch.delenv("ENTSOE_TOKEN", raising=False)
    q = data.load_quarters()
    assert len(data.quarter_gaps(q)) == 0
    assert (q[q.index < "2026-11-20 23:00"] == 0.2).all()  # bestaande waarden blijven staan
