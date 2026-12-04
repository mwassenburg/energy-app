"""Export en meldingen voor het dashboard: D-n uit de run van 13:10, gaten blijven gaten,
en de meldingen gaan één keer uit."""
import datetime as dt

import numpy as np
import pandas as pd
import pytest

from wattmodel import competitors, dashboard as d

NOW = pd.Timestamp("2026-12-04 15:00", tz="Europe/Amsterdam")


def history(days):
    """Per dag S een ochtend- en een middagrun: anker S+1, horizon n voorspelt dag S+1+n."""
    rows = []
    for s in days:
        for slot, value in (("ochtend", 0.99), ("middag", None)):
            for n in range(1, 8):
                start = (pd.Timestamp(s, tz=d.TZ) + pd.Timedelta(days=1 + n)).tz_convert("UTC")
                for t in pd.date_range(start, periods=24, freq="h"):
                    rows.append({"time": t, "forecast": value if value else 0.20 + n / 100, "forecast_raw": 0.19,
                                 "horizon": n, "anchor_day": str(s + dt.timedelta(days=1)), "prices_complete": True,
                                 "run_at": pd.Timestamp(s, tz=d.TZ).tz_convert("UTC") + pd.Timedelta(hours=13), "slot": slot})
    return pd.DataFrame(rows).set_index("time")


@pytest.fixture()
def repo(tmp_path, monkeypatch):
    data, out = tmp_path / "data", tmp_path / "out"
    data.mkdir(), out.mkdir()
    for name, value in (("DATA_DIR", data), ("OUT", out), ("DASH", out / "dashboard")):
        monkeypatch.setattr(d, name, value)
    monkeypatch.setattr(competitors, "COMP_DIR", data / "competitors")
    monkeypatch.setattr(d.bouwstenen, "build", lambda now=None: {"fouten": {"TTF": "429"}, "ned_snapshot": None, "brandstof": {}})
    days = [dt.date(2026, 11, 20) + dt.timedelta(days=i) for i in range(15) if i != 5]   # 25 nov: geen run
    history(days).to_parquet(out / "forecast_history.parquet")
    idx = pd.date_range("2026-11-01", "2026-12-04 22:00", freq="h", tz="UTC")
    price = pd.Series(0.25, index=idx)
    price[pd.Timestamp("2026-12-03 17:00", tz="UTC")] = 0.90          # schaarste-uur
    price = price.drop(pd.Timestamp("2026-11-28 10:00", tz="UTC"))    # gat in de bron
    price.to_frame("price").to_parquet(data / "prices_nl.parquet")
    f = pd.DataFrame({"load_fc_de": 70000.0, "wind_on_fc_de": 1000.0, "wind_off_fc_de": 0.0, "solar_fc_de": np.nan}, index=idx)
    f.to_parquet(data / "entsoe_fundamentals.parquet")
    return tmp_path


def test_d_n_komt_uit_de_middagrun_en_telt_dagen_vooruit(repo):
    t = d.model_table(NOW)
    hour = pd.Timestamp("2026-12-01 12:00", tz=d.TZ).tz_convert("UTC")
    assert t.loc[hour, "d1"] == 21.0 and t.loc[hour, "d7"] == 27.0     # ct/kWh, niet de ochtendrun (99)
    assert t.loc[hour, "werkelijk"] == 25.0
    assert t.loc[hour, "residuele_last_de_gw"] == 69.0


def test_gaten_blijven_gaten(repo):
    t = d.model_table(NOW)
    assert pd.isna(t.loc[pd.Timestamp("2026-11-28 10:00", tz="UTC"), "werkelijk"])
    # Geen run op 25 nov: D-1 voor 27 nov ontbreekt, D-2 (run van 24 nov) is er wel.
    hour = pd.Timestamp("2026-11-27 12:00", tz=d.TZ).tz_convert("UTC")
    assert pd.isna(t.loc[hour, "d1"]) and t.loc[hour, "d2"] == 22.0
    future = t[t.index > NOW.tz_convert("UTC") + pd.Timedelta(days=2)]
    assert len(future) and future["werkelijk"].isna().all()
    assert t.index.is_monotonic_increasing and (t.index[1:] - t.index[:-1] == pd.Timedelta(hours=1)).all()


def test_modelfout_noemt_uur_prijzen_en_residuele_last(repo):
    alerts, hours = d.model_error_alert(d.model_table(NOW), NOW)
    assert [h["tijd"] for h in hours] == ["2026-12-03T17:00:00Z"]
    assert hours[0]["werkelijk"] == 90.0 and hours[0]["d1"] == 21.0 and hours[0]["residuele_last_de_gw"] == 69.0
    tekst = alerts[0]["tekst"]
    assert "03-12 18:00" in tekst and "90.0 ct" in tekst and "D-1 21.0 ct" in tekst and "69.0 GW" in tekst


def test_modelfout_kijkt_alleen_48_uur_terug(repo):
    later = NOW + pd.Timedelta(hours=49)
    assert d.model_error_alert(d.model_table(later), later) == ([], [])


def test_vergelijking_houdt_ongecorrigeerd_apart(repo):
    c = d.compare_table(NOW)
    assert {"stroomsignaal", "stroomsignaal_ongecorrigeerd"} <= set(c.columns)
    row = c.loc[(pd.Timestamp("2026-12-01 12:00", tz=d.TZ).tz_convert("UTC"), 3)]
    assert row["stroomsignaal"] == 23.0 and row["stroomsignaal_ongecorrigeerd"] == 19.0


def test_logging_meldt_niet_over_dagen_voor_de_start(repo):
    alerts, state = d.logging_alerts(NOW)
    assert alerts == [] and state["gestart"] is None
    log = competitors.COMP_DIR / "_log"
    log.mkdir(parents=True)
    (log / "2026-12-04.json").write_text("{}")
    alerts, state = d.logging_alerts(NOW)
    assert len(alerts) == len(competitors.enabled()) and all(a["soort"] == "logging" for a in alerts)
    # Voor 14:30 beoordelen we gisteren, en toen liep de logging nog niet.
    assert d.logging_alerts(NOW.normalize() + pd.Timedelta(hours=14))[0] == []


def test_verouderde_brondata_wordt_gemeld(repo):
    assert d.staleness_alerts(d.model_table(NOW), NOW) == []
    later = NOW + pd.Timedelta(days=2)
    titels = [a["titel"] for a in d.staleness_alerts(d.model_table(later), later)]
    assert titels == ["Modelrun van 13:10 ontbreekt", "Werkelijke prijzen lopen achter"]


def test_melding_gaat_een_keer_uit(repo, monkeypatch):
    sent = []
    monkeypatch.setattr(d, "alert", lambda title, message: sent.append(title) or True)
    a = [{"id": "modelfout:x", "soort": "modelfout", "titel": "T", "tekst": "t"},
         {"id": "logging:y", "soort": "logging", "titel": "L", "tekst": "l"}]
    assert d.send_new(a, NOW, ("modelfout",)) == ["modelfout:x"]
    assert d.send_new(a, NOW, ("modelfout",)) == []
    assert d.send_new(a, NOW, ("modelfout", "logging")) == ["logging:y"]
    assert len(sent) == 2


def test_zonder_ntfy_wordt_niets_als_verstuurd_genoteerd(repo, monkeypatch):
    monkeypatch.setattr(d, "alert", lambda title, message: False)
    a = [{"id": "modelfout:x", "soort": "modelfout", "titel": "T", "tekst": "t"}]
    assert d.send_new(a, NOW, ("modelfout",)) == [] and d._sent() == {}


def test_build_schrijft_de_drie_bestanden(repo, monkeypatch):
    monkeypatch.setattr(d, "alert", lambda title, message: True)
    status = d.build(NOW, send=("modelfout",))
    assert {p.name for p in d.DASH.iterdir()} == {"model_uur.csv", "concurrenten_uur.csv", "status.json", "sent.json"}
    assert status["generated_at"] == "2026-12-04T14:00:00Z" and status["verstuurd"]
    assert pd.read_csv(d.DASH / "model_uur.csv").columns[0] == "tijd"
    assert [a["titel"] for a in status["meldingen"] if a["soort"] == "bron"] == ["Bron niet ververst: TTF"]
    ww = next(p for p in status["partijen"] if p["id"] == "wattwanneer")
    assert ww["actief"] is False and "toestemming" in ww["reden"]
