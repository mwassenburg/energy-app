"""Logger voor de voorspellingen van concurrenten: lezen, bewaren, beoordelen en D-n tellen.
De fixtures zijn ingekorte echte antwoorden van 4 december 2026."""
import datetime as dt
import json
from pathlib import Path

import pandas as pd
import pytest

from wattmodel import competitors as c

FIX = Path(__file__).parent / "fixtures" / "competitors"
DAY = dt.date(2026, 12, 4)


def fixture(name):
    return json.loads((FIX / f"{name}.json").read_text())


@pytest.fixture()
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(c, "COMP_DIR", tmp_path)
    for key in c.enabled():
        monkeypatch.setitem(c.SOURCES[key], "fetch", lambda key=key: fixture(key))
        monkeypatch.setitem(c.SOURCES[key], "min_forecast_hours", 24)   # fixtures zijn ingekort
    return tmp_path


@pytest.mark.parametrize("key", ["jeroen", "stroomvoorspeller", "epexpredictor", "stroomprijsvoorspeller"])
def test_parsers_geven_utc_en_euro_per_kwh(key):
    out = c.SOURCES[key]["parse"](fixture(key))
    assert out["rows"], key
    for r in out["rows"]:
        assert r["t"].endswith("Z")
        assert -0.5 < r["p"] < 5, "prijs hoort in EUR/kWh te staan, niet in EUR/MWh"
    assert any(not r["known"] for r in out["rows"])


def test_stroomvoorspeller_bewaart_gecorrigeerd_en_ongecorrigeerd_apart():
    js = fixture("stroomvoorspeller")
    js["forecasts"][0]["predicted"], js["forecasts"][0]["predicted_raw"] = 200.0, 180.0
    row = c.parse_stroomvoorspeller(js)["rows"][0]
    assert (row["p"], row["p_raw"]) == (0.2, 0.18)


def test_nieuw_formaat_is_een_formaatfout_en_geen_lege_snapshot():
    # De weigering die WattWanneer sinds eind november teruggeeft is geldige JSON zonder prijzen.
    for key in c.enabled():
        with pytest.raises(c.FormatError):
            c.SOURCES[key]["parse"](fixture("wattwanneer_geweigerd"))


def test_tijd_zonder_tijdzone_wordt_geweigerd():
    js = fixture("stroomprijsvoorspeller")
    js["uren"][0]["tijd"] = "2026-12-05T00:00:00"
    with pytest.raises(c.FormatError):
        c.parse_stroomprijsvoorspeller(js)


def test_wattwanneer_en_markvis_worden_niet_opgehaald():
    assert "wattwanneer" not in c.enabled() and "markvis" not in c.enabled()
    assert "fetch" not in c.SOURCES["wattwanneer"] and c.SOURCES["wattwanneer"]["reason"]


def test_snapshot_bewaart_en_eerste_van_de_dag_blijft_staan(store):
    now = pd.Timestamp("2026-12-04 14:00", tz=c.TZ)
    assert set(c.snapshot(now=now).values()) == {"opgeslagen"}
    first = (store / "jeroen" / "2026-12-04.json").read_text()
    assert set(c.snapshot(now=now + pd.Timedelta(minutes=30)).values()) == {"al aanwezig"}
    assert (store / "jeroen" / "2026-12-04.json").read_text() == first
    assert all(r["ok"] for r in c.check(DAY).values())


def test_check_onderscheidt_de_vijf_manieren_van_falen(store, monkeypatch):
    def boom():
        raise ConnectionError("geen verbinding")

    def leeg():
        js = fixture("stroomprijsvoorspeller")
        for u in js["uren"]:
            u["bekend"] = True
        return js

    def kort():
        js = fixture("epexpredictor")
        js["prices"] = js["prices"][:60]
        return js

    monkeypatch.setitem(c.SOURCES["jeroen"], "fetch", boom)
    monkeypatch.setitem(c.SOURCES["stroomvoorspeller"], "fetch", lambda: fixture("wattwanneer_geweigerd"))
    monkeypatch.setitem(c.SOURCES["stroomprijsvoorspeller"], "fetch", leeg)
    monkeypatch.setitem(c.SOURCES["epexpredictor"], "fetch", kort)
    c.snapshot(now=pd.Timestamp("2026-12-04 14:00", tz=c.TZ))
    res = c.check(DAY)
    assert res["jeroen"]["problem"] == "ontbreekt" and "ConnectionError" in res["jeroen"]["detail"]
    assert res["stroomvoorspeller"]["problem"] == "onleesbaar"
    assert res["stroomprijsvoorspeller"]["problem"] == "leeg"
    assert res["epexpredictor"]["problem"] == "onvolledig"
    assert not (store / "jeroen" / "2026-12-04.json").exists()


def test_check_meldt_ongewijzigd_sinds_gisteren(store):
    c.snapshot(now=pd.Timestamp("2026-12-04 14:00", tz=c.TZ))
    c.snapshot(now=pd.Timestamp("2026-12-05 14:00", tz=c.TZ))
    res = c.check(dt.date(2026, 12, 5))
    assert {r["problem"] for r in res.values()} == {"ongewijzigd"}


def test_check_zonder_poging_is_ontbreekt(store):
    assert {r["problem"] for r in c.check(DAY).values()} == {"ontbreekt"}


def test_frame_telt_d_n_vanaf_de_dag_na_morgen_en_middelt_kwartieren(store):
    c.snapshot(now=pd.Timestamp("2026-12-04 14:00", tz=c.TZ))
    f = c.frame(today=DAY)
    assert set(f["party"]) == set(c.enabled())
    local = f["time"].dt.tz_convert(c.TZ).dt.date
    # Snapshot van 4 dec: 5 dec is de veiling (horizon 0, telt niet), 6 dec is D-1.
    assert (local[f["horizon"] == 1] == dt.date(2026, 12, 6)).all()
    assert f["horizon"].between(1, 7).all()
    doc = c.load("jeroen", DAY)
    q = [r["p"] for r in doc["rows"] if r["t"].startswith("2026-12-06T10:")]
    got = f[(f["party"] == "jeroen") & (f["time"] == pd.Timestamp("2026-12-06T10:00Z"))]["p"].iloc[0]
    assert len(q) == 4 and got == pytest.approx(sum(q) / 4)
