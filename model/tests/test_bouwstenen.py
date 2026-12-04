"""Bouwstenen voor grafiek 3, 4 en 5: soort per waarde, gaten blijven gaten, schattingen zijn herkenbaar."""
import numpy as np
import pandas as pd

from wattmodel import bouwstenen as b

IDX = pd.date_range("2026-12-04 23:00", periods=48, freq="h", tz="UTC")     # 5 en 6 december lokaal


def measured():
    idx = pd.date_range("2026-11-27", "2026-12-04 22:00", freq="h", tz="UTC")
    return pd.DataFrame({"kern": 0.5, "kolen": 3.0, "overig": 1.0, "gas": 8.0}, index=idx)


def ned(hours=48, gap=None):
    def ser(v):
        s = {t.isoformat(): v * 1e6 for t in IDX[:hours]}
        if gap:
            s.pop(IDX[gap].isoformat())
        return s
    return {"series": {"load": ser(15), "wind": ser(2), "wind_offshore": ser(1), "solar": ser(0), "gas_power": ser(7)}}


def test_meting_per_bron_in_gw_per_uur_en_bruinkool_telt_bij_kolen():
    js = {"unix_seconds": [1796342400 + 900 * i for i in range(8)],
          "production_types": [{"name": "Fossil hard coal", "data": [1000] * 8}, {"name": "Fossil brown coal / lignite", "data": [2000] * 8},
                               {"name": "Load", "data": [10000, 12000, None, None, None, None, None, None]}, {"name": "Residual load", "data": [1] * 8}]}
    f = b.measured_frame(js)
    assert list(f["kolen"]) == [3.0, 3.0] and f["vraag"].iloc[0] == 11.0 and np.isnan(f["vraag"].iloc[1])
    assert "Residual load" not in f.columns


def test_opgesteld_vermogen_neemt_laatste_jaar_met_waarde():
    js = {"time": ["2024", "2025", "2026"], "production_types": [{"name": "Fossil gas", "data": [18.41, 18.41, None]}, {"name": "Solar AC", "data": [1, 2, 3]}]}
    assert b.installed(js) == {"gas": {"gw": 18.41, "jaar": "2025"}}


def test_nl_extern_en_geschat_apart_en_import_is_sluitpost():
    out = b.nl_blocks(ned(), measured(), IDX)
    kinds = out.groupby("reeks")["soort"].agg(set).to_dict()
    assert kinds["vraag"] == {b.EXTERN} and kinds["gas"] == {b.EXTERN}
    assert kinds["kern"] == kinds["kolen"] == kinds["interconnectie"] == {b.GESCHAT}
    imp = out[out["reeks"] == "interconnectie"]["gw"]
    assert np.allclose(imp, 15 - (2 + 1 + 0 + 7 + 0.5 + 3.0 + 1.0))
    assert "wkk" not in set(out["reeks"])          # geen bron: blijft leeg


def test_gat_in_een_bron_wordt_geen_import():
    out = b.nl_blocks(ned(gap=10), measured(), IDX)
    t = IDX[10]
    assert out[(out["tijd"] == t) & (out["reeks"].isin(["vraag", "interconnectie", "gas"]))].empty
    assert len(out[(out["tijd"] == t) & (out["reeks"] == "kern")]) == 1
    # NED stopt na 30 uur: daarna geen vraag en dus ook geen sluitpost.
    short = b.nl_blocks(ned(hours=30), measured(), IDX)
    assert short[short["reeks"] == "interconnectie"]["tijd"].max() == IDX[29]


def fundamentals():
    idx = pd.date_range(pd.Timestamp("2026-11-01", tz="UTC"), IDX[23], freq="h")       # ENTSO-E t/m "morgen"
    f = pd.DataFrame({"load_fc_de": 60000.0, "wind_on_fc_de": 5000.0, "wind_off_fc_de": 1000.0, "solar_fc_de": np.nan}, index=idx)
    return f


def test_de_extern_tot_en_met_morgen_daarna_geschat():
    ren = pd.DataFrame({"wind_land": 4.0, "wind_zee": 2.0, "zon": 0.0}, index=IDX)
    out = b.de_blocks(fundamentals(), measured(), ren, IDX)
    rl = out[out["reeks"] == "residuele_last"].set_index("tijd")
    assert rl.loc[IDX[5], "soort"] == b.EXTERN and rl.loc[IDX[5], "gw"] == 54.0      # zon 's nachts leeg = 0
    assert rl.loc[IDX[30], "soort"] == b.GESCHAT and rl.loc[IDX[30], "gw"] == 54.0   # 60 - 4 - 2 - 0
    assert set(out[out["reeks"] == "kolen"]["soort"]) == {b.GESCHAT}


def test_de_zonder_weerschatting_blijft_na_morgen_leeg():
    out = b.de_blocks(fundamentals(), measured(), None, IDX)
    rl = out[out["reeks"] == "residuele_last"]
    assert rl["tijd"].max() == IDX[23]
    assert len(out[(out["reeks"] == "vraag") & (out["soort"] == b.GESCHAT)]) == 24


def test_zelfde_uur_van_de_week_vraagt_twee_weken():
    s = pd.Series(1.0, index=pd.date_range("2026-11-20", "2026-12-04 22:00", freq="h", tz="UTC"))
    s[IDX[0] - pd.Timedelta(days=7)] = 3.0
    est = b.same_hour_of_week(s, IDX[:2])
    assert est.iloc[0] == 2.0 and est.iloc[1] == 1.0
    assert b.same_hour_of_week(s.iloc[-100:], IDX[:1]).isna().all()


def test_schatting_duitse_wind_volgt_het_weer():
    rng = np.random.default_rng(0)
    idx = pd.date_range("2026-01-01", periods=3000, freq="h", tz="UTC")
    wind = rng.uniform(0, 20, len(idx))
    w = pd.DataFrame({"de_north_wind_speed_100m": wind, "northsea_wind_speed_100m": wind, "de_south_shortwave_radiation": 0.0, "de_north_temperature_2m": 5.0}, index=idx)
    f = pd.DataFrame({"wind_on_fc_de": wind * 2000, "wind_off_fc_de": wind * 300, "solar_fc_de": 0.0}, index=idx)
    fc = w.iloc[:48].copy()
    fc["de_north_wind_speed_100m"] = fc["northsea_wind_speed_100m"] = [2.0] * 24 + [18.0] * 24
    est = b.estimate_de_renewables(w, f, fc)
    assert est["wind_land"].iloc[:24].mean() < 8 < 30 < est["wind_land"].iloc[24:].mean()
    assert (est >= 0).all().all() and list(est.columns) == ["wind_land", "wind_zee", "zon"]


def test_krapste_uur_per_dag():
    blocks = b.nl_blocks(ned(), measured(), IDX)
    blocks.loc[(blocks["reeks"] == "vraag") & (blocks["tijd"] == IDX[18]), "gw"] = 19.0
    hours = b.tight_hours(blocks)
    assert [h["dag"] for h in hours] == ["2026-12-05", "2026-12-06"]
    assert hours[0]["uur"] == "2026-12-05T17:00:00Z" and hours[0]["vraag_gw"] == 19.0 and hours[0]["wind_gw"] == 3.0


def test_dagkoersen_zonder_opvulling():
    js = {"chart": {"result": [{"timestamp": [1796342400, 1796428800, 1796515200], "indicators": {"quote": [{"close": [80.0, None, 82.5]}]}}]}}
    s = b.fuel_series(js)
    assert list(s) == [80.0, 82.5] and len(s) == 2
    assert b.fuel_series({"chart": {"result": None, "error": {"description": "No data found"}}}).empty


def test_gemiste_koers_laat_bewaarde_koersen_staan():
    day = lambda d: pd.Timestamp(f"2026-12-0{d}")  # noqa: E731
    cache = pd.DataFrame({"ttf_eur_mwh": [80.0, 81.0], "eua_eur_ton": [79.0, 80.0]}, index=[day(1), day(2)])
    out = b.merge_fuels(cache, {"ttf_eur_mwh": None, "eua_eur_ton": pd.Series([80.5, 81.5], index=[day(2), day(3)])})
    assert list(out["ttf_eur_mwh"].dropna()) == [80.0, 81.0] and np.isnan(out.loc[day(3), "ttf_eur_mwh"])
    assert list(out["eua_eur_ton"]) == [79.0, 80.5, 81.5]
    assert list(b.merge_fuels(pd.DataFrame(), {"ttf_eur_mwh": pd.Series([1.0], index=[day(1)])})["ttf_eur_mwh"]) == [1.0]
