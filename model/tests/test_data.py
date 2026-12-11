"""D22: regressietests voor price_gaps en fill_price_gaps, en voor last_full_day.

Het incident: op 10 oktober 2026 leverde energy-charts die dag twee dagen te laat. Een missende dag
breekt de lagfeatures stil (zie test_features.py), dus deze twee functies zijn de vangnetten: gaten
opvullen uit een tweede bron, en wat overblijft laten zien zodat de dagelijkse run faalt (D9).
"""
import datetime as dt

import pandas as pd
import pytest

from wattmodel import data
from wattmodel.model import last_full_day

TZ = "Europe/Amsterdam"


def uren(van: str, tot: str) -> pd.DatetimeIndex:
    return pd.date_range(pd.Timestamp(van, tz=TZ), pd.Timestamp(tot, tz=TZ), freq="h", inclusive="left").tz_convert("UTC")


def reeks(van: str, tot: str, waarde: float = 0.10) -> pd.Series:
    i = uren(van, tot)
    return pd.Series(waarde, index=i, name="price")


def test_price_gaps_zonder_gat():
    s = reeks("2026-10-01", "2026-10-15")
    assert len(data.price_gaps(s, days=30)) == 0


def test_price_gaps_vindt_een_missende_dag():
    s = reeks("2026-10-01", "2026-10-15")
    gat = uren("2026-10-10", "2026-10-11")
    s = s.drop(gat)
    g = data.price_gaps(s, days=30)
    assert len(g) == 24
    assert g.min() == gat.min() and g.max() == gat.max()


def test_price_gaps_kijkt_niet_verder_terug_dan_days():
    """Een gat van vorige maand hoort de dagelijkse run niet meer te laten falen."""
    s = reeks("2026-08-01", "2026-10-15").drop(uren("2026-08-05", "2026-08-06"))
    assert len(data.price_gaps(s, days=30)) == 0
    assert len(data.price_gaps(s, days=90)) == 24


def test_fill_price_gaps_vult_uit_energyzero(monkeypatch):
    s = reeks("2026-10-01", "2026-10-15")
    gat = uren("2026-10-10", "2026-10-11")
    met_gat = s.drop(gat)

    gevraagd: list[tuple[dt.date, dt.date]] = []

    def nep(start, end):
        gevraagd.append((start, end))
        return pd.Series(0.22, index=gat, name="price")

    monkeypatch.setattr(data, "fetch_prices_energyzero", nep)
    monkeypatch.delenv("ENTSOE_TOKEN", raising=False)
    out = data.fill_price_gaps(met_gat, days=30)

    assert len(data.price_gaps(out, days=30)) == 0
    assert out.reindex(gat).eq(0.22).all()
    # de reeks blijft gesorteerd en zonder dubbele uren
    assert out.index.is_monotonic_increasing and out.index.is_unique
    # er is om een dag marge rond het gat gevraagd
    assert gevraagd and gevraagd[0][0] <= dt.date(2026, 10, 9) and gevraagd[0][1] >= dt.date(2026, 10, 11)


def test_fill_price_gaps_overschrijft_bestaande_uren_niet(monkeypatch):
    s = reeks("2026-10-01", "2026-10-15", waarde=0.10)
    gat = uren("2026-10-10", "2026-10-11")
    met_gat = s.drop(gat)
    # De tweede bron levert ook uren die we al hadden, met een andere waarde.
    monkeypatch.setattr(data, "fetch_prices_energyzero", lambda a, b: pd.Series(0.99, index=uren("2026-10-09", "2026-10-12"), name="price"))
    monkeypatch.delenv("ENTSOE_TOKEN", raising=False)
    out = data.fill_price_gaps(met_gat, days=30)
    assert out.loc[uren("2026-10-09", "2026-10-10")].eq(0.10).all()  # eigen uren blijven staan
    assert out.reindex(gat).eq(0.99).all()                            # alleen het gat is gevuld


def test_fill_price_gaps_laat_het_gat_staan_als_de_bron_faalt(monkeypatch):
    s = reeks("2026-10-01", "2026-10-15")
    gat = uren("2026-10-10", "2026-10-11")
    met_gat = s.drop(gat)

    def stuk(a, b):
        raise RuntimeError("EnergyZero doet niet open")

    monkeypatch.setattr(data, "fetch_prices_energyzero", stuk)
    monkeypatch.delenv("ENTSOE_TOKEN", raising=False)
    out = data.fill_price_gaps(met_gat, days=30)
    # Niets gevuld, en het gat is nog te zien: zo faalt prices_complete in de dagelijkse run.
    assert len(data.price_gaps(out, days=30)) == 24


def test_fill_price_gaps_zonder_gat_roept_niets_aan(monkeypatch):
    def nooit(a, b):
        raise AssertionError("er was geen gat")

    monkeypatch.setattr(data, "fetch_prices_energyzero", nooit)
    s = reeks("2026-10-01", "2026-10-15")
    pd.testing.assert_series_equal(data.fill_price_gaps(s, days=30), s)


@pytest.mark.parametrize("tot, verwacht", [
    ("2026-10-15 00:00", "2026-10-14"),   # t/m 14 okt 23:00 bekend
    ("2026-10-15 13:00", "2026-10-14"),   # halve dag erbij verandert niets
])
def test_last_full_day(tot, verwacht):
    s = reeks("2026-10-01", tot)
    assert last_full_day(s) == pd.Timestamp(verwacht)


def test_last_full_day_op_de_klokwisseldag():
    """25 oktober 2026 heeft 25 uur; de drempel van 23 uur moet die dag ook volledig vinden (D27)."""
    s = reeks("2026-10-20", "2026-10-26")
    assert last_full_day(s) == pd.Timestamp("2026-10-25")


def test_quarter_gaps_vindt_ontbrekend_kwartier():
    i = pd.date_range(data.QUARTERS_START.tz_convert("UTC"), periods=96 * 3, freq="15min", tz="UTC")
    q = pd.Series(0.1, index=i).drop(i[100])
    gaps = data.quarter_gaps(q)
    assert list(gaps) == [i[100]]


def test_quarter_gaps_klokwissel_oktober_2025():
    # 26 okt 2025: de dag heeft 25 uur, dus 100 kwartieren; in UTC loopt de reeks gewoon door.
    i = pd.date_range(pd.Timestamp("2025-10-01", tz=TZ), pd.Timestamp("2025-10-28", tz=TZ), freq="15min", inclusive="left").tz_convert("UTC")
    assert len(data.quarter_gaps(pd.Series(0.1, index=i))) == 0
    dag = pd.Series(1, index=i).tz_convert(TZ)
    assert (dag.index.date == dt.date(2025, 10, 26)).sum() == 100


def _ec_antwoord(prijzen):
    t0 = int(pd.Timestamp("2026-11-21", tz=TZ).timestamp())
    return {"unix_seconds": [t0 + 900 * k for k in range(len(prijzen))], "price": prijzen}


def test_fetch_quarters_vult_null_aan_uit_entsoe(monkeypatch):
    # 21 nov 2026: energy-charts gaf kwartieren als null; ENTSO-E vult die aan, de rest blijft energy-charts.
    monkeypatch.setenv("ENTSOE_TOKEN", "x")
    monkeypatch.setattr(data, "_get", lambda *a, **k: _ec_antwoord([100.0, None, None, 80.0]))
    from wattmodel import entsoe
    t0 = pd.Timestamp("2026-11-21", tz=TZ).tz_convert("UTC")
    monkeypatch.setattr(entsoe, "fetch_quarters", lambda z, a, b: pd.Series([0.5, 0.09, 0.091, 0.5], index=pd.date_range(t0, periods=4, freq="15min")))
    q = data.fetch_quarters(dt.date(2026, 11, 21), dt.date(2026, 11, 22))
    assert list(q.round(3)) == [0.1, 0.09, 0.091, 0.08]


def test_fetch_quarters_zonder_token_geen_nan(monkeypatch):
    monkeypatch.delenv("ENTSOE_TOKEN", raising=False)
    monkeypatch.setattr(data, "_get", lambda *a, **k: _ec_antwoord([100.0, None, 90.0]))
    q = data.fetch_quarters(dt.date(2026, 11, 21), dt.date(2026, 11, 22))
    assert len(q) == 2 and not q.isna().any()


def test_fetch_quarters_energy_charts_plat_entsoe_neemt_over(monkeypatch):
    monkeypatch.setenv("ENTSOE_TOKEN", "x")
    def kapot(*a, **k):
        raise RuntimeError("503")
    monkeypatch.setattr(data, "_get", kapot)
    from wattmodel import entsoe
    t0 = pd.Timestamp("2026-11-21", tz=TZ).tz_convert("UTC")
    monkeypatch.setattr(entsoe, "fetch_quarters", lambda z, a, b: pd.Series([0.1, 0.2], index=pd.date_range(t0, periods=2, freq="15min")))
    assert len(data.fetch_quarters(dt.date(2026, 11, 21), dt.date(2026, 11, 22))) == 2


def test_weer_extra_duitse_punten_haalt_alleen_het_staartje_op(tmp_path, monkeypatch):
    """Bestand recent: niet ophalen. Bestand oud: alleen de ontbrekende dagen. Ophalen mislukt: verder met wat er ligt."""
    import datetime as dt

    import pandas as pd

    from wattmodel import data
    path = tmp_path / "weather_de.parquet"
    idx = pd.date_range("2026-11-01", "2026-11-30 23:00", freq="h", tz="UTC")
    pd.DataFrame({"de_sh_wind_speed_100m": 1.0}, index=idx).astype("float32").to_parquet(path)
    calls = []

    def fake(start, end, locations=None, retries=6):
        calls.append((start, end, locations))
        i = pd.date_range(start, pd.Timestamp(end) + pd.Timedelta(hours=23), freq="h", tz="UTC")
        return pd.DataFrame({"de_sh_wind_speed_100m": 2.0}, index=i).astype("float32")

    monkeypatch.setattr(data, "fetch_weather_archive", fake)
    assert len(data.load_weather_de(path, today=dt.date(2026, 12, 3))) == len(idx) and not calls
    w = data.load_weather_de(path, today=dt.date(2026, 12, 10))
    assert calls == [(dt.date(2026, 12, 1), dt.date(2026, 12, 10), data.LOCATIONS_DE)]
    assert w.index.max() == pd.Timestamp("2026-12-10 23:00", tz="UTC") and w.index.is_unique and len(pd.read_parquet(path)) == len(w)

    def kapot(*a, **k):
        raise RuntimeError("HTTP 429")

    monkeypatch.setattr(data, "fetch_weather_archive", kapot)
    assert len(data.load_weather_de(path, today=dt.date(2026, 12, 30))) == len(w)


def test_verwachting_extra_duitse_punten_valt_terug_op_bewaarde_stand(tmp_path, monkeypatch):
    """Vangnet voor 429 van Open-Meteo: geslaagd = bewaren, mislukt = de bewaarde stand tot 36 uur oud, daarna een fout."""
    import pandas as pd
    import pytest

    from wattmodel import data
    path = tmp_path / "fc.parquet"
    now = pd.Timestamp("2026-12-10 12:10", tz="UTC")

    def fake(locations, days=10, past_days=7, retries=3):
        i = pd.date_range(fake.now.floor("D") - pd.Timedelta(days=past_days), periods=(days + past_days) * 24, freq="h", tz="UTC")
        return pd.DataFrame({"de_sh_wind_speed_100m": fake.value}, index=i).astype("float32")

    def kapot(*a, **k):
        raise RuntimeError("HTTP 429")

    monkeypatch.setattr(data, "fetch_weather_forecast_multi", kapot)
    with pytest.raises(RuntimeError, match="geen bruikbare bewaarde stand"):
        data.load_weather_de_forecast(path, now=now)

    fake.now, fake.value = now, 1.0
    monkeypatch.setattr(data, "fetch_weather_forecast_multi", fake)
    fc, note = data.load_weather_de_forecast(path, now=now)
    assert note == "" and data.FC_FETCHED_COL not in fc and path.exists()

    monkeypatch.setattr(data, "fetch_weather_forecast_multi", kapot)
    later = now + pd.Timedelta(hours=11)
    fc2, note2 = data.load_weather_de_forecast(path, now=later)
    assert fc2.equals(fc) and "10-12 13:10" in note2 and data.FC_FETCHED_COL not in fc2
    with pytest.raises(RuntimeError, match="37 uur oud"):
        data.load_weather_de_forecast(path, now=now + pd.Timedelta(hours=37))

    # een latere geslaagde aanvraag vervangt de verwachting, houdt de oudere dagen vast en ruimt op na 21 dagen
    fake.now, fake.value = now + pd.Timedelta(days=2), 2.0
    monkeypatch.setattr(data, "fetch_weather_forecast_multi", fake)
    fc3, note3 = data.load_weather_de_forecast(path, now=fake.now)
    kept = pd.read_parquet(path)
    assert note3 == "" and (fc3["de_sh_wind_speed_100m"] == 2.0).all() and kept.index.is_unique
    assert kept.index.min() == fc.index.min() and (kept.loc[kept.index < fc3.index.min(), "de_sh_wind_speed_100m"] == 1.0).all()
    fake.now = now + pd.Timedelta(days=40)
    data.load_weather_de_forecast(path, now=fake.now)
    assert pd.read_parquet(path).index.min() >= fake.now - pd.Timedelta(days=21)


def test_verwachting_per_weermodel_splitst_en_valt_terug(tmp_path, monkeypatch):
    """Mix van weermodellen (aanvulling 3.12): één aanvraag, per model een tabel met gewone kolomnamen, eigen vangnet."""
    import pandas as pd
    import pytest

    from wattmodel import data
    path = tmp_path / "modellen.parquet"
    now = pd.Timestamp("2026-12-11 12:10", tz="UTC")
    seen = {}

    def antwoord(url, params, retries=6, backoff=3.0):
        seen.update(params)
        t = pd.date_range("2026-12-04", periods=48, freq="h").strftime("%Y-%m-%dT%H:%M").tolist()
        uur = {"time": t, **{f"{v}_{m}": [float(i)] * 48 for v in data.HOURLY_VARS for i, m in enumerate(data.WEATHER_MODELS)}}
        return [{"hourly": uur} for _ in params["latitude"].split(",")]

    def kapot(*a, **k):
        raise RuntimeError("HTTP 429")

    monkeypatch.setattr(data, "_get", kapot)
    with pytest.raises(RuntimeError, match="geen bruikbare bewaarde stand"):
        data.load_weather_models_forecast(path, now=now)

    monkeypatch.setattr(data, "_get", antwoord)
    fc, note = data.load_weather_models_forecast(path, now=now)
    assert note == "" and tuple(fc) == data.WEATHER_MODELS and seen["models"] == ",".join(data.WEATHER_MODELS)
    assert len(seen["latitude"].split(",")) == 18
    for i, m in enumerate(data.WEATHER_MODELS):
        assert len(fc[m].columns) == 18 * 4 and "de_sh_wind_speed_100m" in fc[m] and "nl_center_temperature_2m" in fc[m]
        assert (fc[m] == float(i)).all().all()

    monkeypatch.setattr(data, "_get", kapot)
    fc2, note2 = data.load_weather_models_forecast(path, now=now + pd.Timedelta(hours=11))
    assert "11-12 13:10" in note2 and all(fc2[m].equals(fc[m]) for m in data.WEATHER_MODELS)
    with pytest.raises(RuntimeError, match="37 uur oud"):
        data.load_weather_models_forecast(path, now=now + pd.Timedelta(hours=37))
