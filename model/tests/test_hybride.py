"""Hybride voorspelling in de schaduw (hybride.py) en de schakelaar van de bias-laag.

De schaduwrun wordt niet gepubliceerd, maar wel elke run bewaard en over twee weken beoordeeld.
Daarom: geen voorkennis in de curve (alleen slotkoersen van voor vandaag), een terugval zonder
gasschaal als de brandstofreeks ontbreekt of oud is, en een historie die per run van de dag de
laatste voorspelling houdt.
"""
import numpy as np
import pandas as pd
import pytest

from wattmodel import hybride
from wattmodel.data import LOCATIONS
from wattmodel.forecast import bias_enabled
from wattmodel.merit import curve
from wattmodel.model import local_day_index

TZ = "Europe/Amsterdam"
TODAY = pd.Timestamp("2026-11-20")
PARAMS = (1.3, 0.02, 0.25, 57.0)   # niveau, helling, extra, knik: prijs gedeeld door de gaskostprijs


def hours(start: str, end: str) -> pd.DatetimeIndex:
    return pd.date_range(pd.Timestamp(start, tz=TZ), pd.Timestamp(end, tz=TZ), freq="h", inclusive="left").tz_convert("UTC")


def fuels(last: str = "2026-11-19", ttf: float = 80.0) -> pd.DataFrame:
    days = pd.bdate_range("2026-09-01", last)
    return pd.DataFrame({"ttf_eur_mwh": ttf, "eua_eur_ton": 80.0}, index=days)


def market(gc_ct: float) -> tuple[pd.Series, pd.Series]:
    """Prijs die de curve exact volgt, met een residuele last die tussen 25 en 68 GW slingert."""
    idx = hours("2026-09-10", "2026-11-21")
    rl = pd.Series(46 + 22 * np.sin(np.arange(len(idx)) / 9.0), index=idx)
    return pd.Series(curve(rl.values, *PARAMS) * gc_ct / 100, index=idx), rl


def test_bias_laag_staat_standaard_uit(monkeypatch):
    monkeypatch.delenv("WATT_BIAS", raising=False)
    assert bias_enabled() is False
    monkeypatch.setenv("WATT_BIAS", "on")
    assert bias_enabled() is True


def test_gaskostprijs_trekt_het_weekend_door():
    gc = hybride.gas_cost(fuels())
    assert gc.loc["2026-11-14"] == pytest.approx(gc.loc["2026-11-13"])          # zaterdag = vrijdag
    assert gc.loc["2026-11-13"] == pytest.approx((80 / 0.55 + 80 * 0.37) / 10)  # ct/kWh


def test_curve_vindt_de_knik_terug_en_schaalt_met_gas():
    gc_ct = float(hybride.gas_cost(fuels()).iloc[-1])
    prices, rl = market(gc_ct)
    rl_hat = pd.Series([40.0, 57.0, 65.0], index=hours("2026-11-22 08:00", "2026-11-22 11:00"))
    c, scaled = hybride.curve_forecast(rl_hat, prices, rl, fuels(), TODAY)
    assert scaled
    assert c.values * 100 == pytest.approx(curve(rl_hat.values, *PARAMS) * gc_ct, rel=0.02)
    assert c.iloc[2] - c.iloc[1] > 5 * (c.iloc[1] - c.iloc[0]) / 17 * 8   # boven de knik veel steiler


def test_curve_gebruikt_geen_slotkoers_van_vandaag_of_later():
    """Een koers van vandaag (of een fout doorgetrokken toekomst) mag het niveau niet bepalen."""
    f = fuels()
    gc_ct = float(hybride.gas_cost(f).iloc[-1])
    prices, rl = market(gc_ct)
    rl_hat = pd.Series([40.0], index=hours("2026-11-22 08:00", "2026-11-22 09:00"))
    base, _ = hybride.curve_forecast(rl_hat, prices, rl, f, TODAY)
    f2 = f.copy()
    f2.loc[TODAY] = {"ttf_eur_mwh": 300.0, "eua_eur_ton": 80.0}
    later, _ = hybride.curve_forecast(rl_hat, prices, rl, f2, TODAY)
    assert later.iloc[0] == pytest.approx(base.iloc[0], rel=0.01)


@pytest.mark.parametrize("bron", [None, "oud"])
def test_zonder_bruikbare_brandstofreeks_valt_de_curve_terug_op_ct(bron):
    prices, rl = market(17.5)
    f = None if bron is None else fuels(last="2026-10-30")   # drie weken oud
    rl_hat = pd.Series([40.0, 65.0], index=hours("2026-11-22 08:00", "2026-11-22 10:00"))
    c, scaled = hybride.curve_forecast(rl_hat, prices, rl, f, TODAY)
    assert not scaled
    assert c.values * 100 == pytest.approx(curve(rl_hat.values, *PARAMS) * 17.5, rel=0.03)


def test_record_houdt_per_run_van_de_dag_de_laatste(tmp_path):
    idx = local_day_index(pd.Timestamp("2026-11-22"))
    sh = pd.DataFrame({"horizon": 1, "boom": 0.20, "curve": 0.30, "boom_rl": 0.22, "hybride_licht": 0.25,
                       "hybride": 0.26, "rl_hat": 50.0, "gasschaal": True}, index=idx)
    path = tmp_path / "s.parquet"
    middag = pd.Timestamp("2026-11-20 13:15", tz=TZ)
    hybride.record(sh, pd.Timestamp("2026-11-21"), path, now=middag)
    hybride.record(sh.assign(hybride=0.28), pd.Timestamp("2026-11-21"), path, now=middag + pd.Timedelta(hours=1))
    h = hybride.record(sh, pd.Timestamp("2026-11-21"), path, now=pd.Timestamp("2026-11-20 18:35", tz=TZ))
    assert len(h) == 48 and set(h["slot"]) == {"middag", "avond"}
    assert (h[h["slot"] == "middag"]["hybride"] == 0.28).all()
    prices = pd.Series(0.24, index=idx)
    s = hybride.score(prices, path)
    assert s.loc[1, "uren"] == 24 and s.loc[1, "boom_fout"] == pytest.approx(4.0) and s.loc[1, "hybride_boven_10ct"] == 0


def test_schaduw_zonder_tweede_boommodel():
    """De lichte variant (gepubliceerd boommodel gemiddeld met de curve) op klein, verzonnen weer."""
    rng = np.random.default_rng(1)
    idx = hours("2026-08-01", "2026-11-29")
    cols = [f"{loc}_{v}" for loc in LOCATIONS for v in ("temperature_2m", "wind_speed_100m", "shortwave_radiation", "cloud_cover")]
    w = pd.DataFrame(rng.uniform(0, 40, (len(idx), len(cols))), index=idx, columns=cols).astype("float32")
    wind = w[[c for c in cols if c.endswith("wind_speed_100m")]].mean(axis=1)
    rl = (70 - 1.5 * wind).clip(lower=5)                               # GW: weinig wind is veel residuele last
    known = idx[idx < hours("2026-11-21", "2026-11-22")[0]]
    fund = pd.DataFrame({"load_fc_de": 70000.0, "wind_on_fc_de": (70 - rl) * 1000, "wind_off_fc_de": 0.0,
                         "solar_fc_de": 0.0}, index=idx).loc[known]
    gc_ct = float(hybride.gas_cost(fuels()).iloc[-1])
    prices = pd.Series(curve(rl.loc[known].values, *PARAMS) * gc_ct / 100, index=known)
    target = local_day_index(pd.Timestamp("2026-11-22"))
    boom = pd.DataFrame({"forecast": 0.20, "horizon": 1}, index=target)
    sh = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), today=pd.Timestamp("2026-11-20", tz=TZ), with_tree=False)
    assert len(sh) == 24 and sh["rl_hat"].notna().all() and sh["boom_rl"].isna().all()
    assert sh["hybride_licht"].values == pytest.approx(((sh["boom"] + sh["curve"]) / 2).values)
    assert (sh["rl_hat"] - rl.reindex(target)).abs().mean() < 6       # de schatting volgt het weer


# --- 18 weerpunten en de curve over de foutmarge (test C2, 10 dec 2026) ---------------------------------

def _weer(idx, locs, seed):
    rng = np.random.default_rng(seed)
    cols = [f"{loc}_{v}" for loc in locs for v in ("temperature_2m", "wind_speed_100m", "shortwave_radiation", "cloud_cover")]
    return pd.DataFrame(rng.uniform(0, 40, (len(idx), len(cols))), index=idx, columns=cols).astype("float32")


def test_verwachte_curve_ligt_boven_de_puntcurve_rond_de_knik():
    """Boven de knik is de curve steil: met een foutmarge is de verwachte prijs hoger dan de prijs bij de
    verwachte last. Ver onder de knik en zonder marge verandert er niets."""
    idx = hours("2026-11-22", "2026-11-23")[:3]
    rl_hat, horizon = pd.Series([30.0, 56.0, 30.0], index=idx), pd.Series([1, 1, 2], index=idx)
    spreads = {1: np.array([-5.0, 0.0, 5.0])}
    e = hybride.expected_curve(rl_hat, horizon, PARAMS, 18.0, spreads)
    punt = curve(rl_hat.values, *PARAMS) * 18.0 / 100
    assert e.iloc[0] == pytest.approx(punt[0])                         # lineair stuk: gemiddelde is de puntwaarde
    assert e.iloc[1] == pytest.approx(punt[1] + 0.25 * 4.0 / 3 * 18.0 / 100)   # alleen +5 GW komt 4 GW boven de knik
    assert e.iloc[2] == pytest.approx(punt[2])                         # dag +2 heeft geen marge


def test_foutmarge_komt_uit_de_naspeelrun_tot_er_genoeg_eigen_uren_zijn(tmp_path):
    seed = tmp_path / "seed.csv"
    pd.DataFrame([[-1.0, 0.0, 1.0]], index=pd.Index([1], name="horizon"), columns=["a", "b", "c"]).to_csv(seed)
    idx = hours("2026-11-01", "2026-11-21")                            # 480 uur
    rl = pd.Series(50.0, index=idx)
    hist = pd.DataFrame({"horizon": 1, "rl_hat18": 47.0}, index=idx)
    hist.index.name = "time"
    hist.iloc[:100].to_parquet(tmp_path / "kort.parquet")
    hist.to_parquet(tmp_path / "lang.parquet")
    assert hybride.spread(rl, tmp_path / "kort.parquet", seed)[1].tolist() == [-1.0, 0.0, 1.0]
    live = hybride.spread(rl, tmp_path / "lang.parquet", seed)[1]
    assert len(live) == 39 and live == pytest.approx(3.0)              # gemeten min geschat
    assert hybride.spread(rl, tmp_path / "geen.parquet", tmp_path / "geen.csv") == {}


def test_foutmarge_telt_verschillende_uren_en_niet_de_drie_runs_per_dag(tmp_path):
    """Drie runs per uur zijn één uur: 100 uren maal drie is 300 rijen en haalt de drempel van 240 niet."""
    seed = tmp_path / "seed.csv"
    pd.DataFrame([[-1.0, 0.0, 1.0]], index=pd.Index([1], name="horizon"), columns=["a", "b", "c"]).to_csv(seed)
    idx = hours("2026-11-01", "2026-11-21")                            # 480 uur
    rl = pd.Series(50.0, index=idx)

    def historie(n):
        runs = [pd.DataFrame({"horizon": 1, "slot": s, "rl_hat18": v}, index=idx[:n]) for s, v in (("ochtend", 40.0), ("middag", 47.0), ("avond", 49.0))]
        h = pd.concat(runs).sort_index()
        h.index.name = "time"
        return h
    historie(100).to_parquet(tmp_path / "kort.parquet")                # 300 rijen, 100 uren
    historie(240).to_parquet(tmp_path / "lang.parquet")                # 720 rijen, 240 uren
    assert hybride.spread(rl, tmp_path / "kort.parquet", seed)[1].tolist() == [-1.0, 0.0, 1.0]
    live = hybride.spread(rl, tmp_path / "lang.parquet", seed)[1]
    assert len(live) == 39 and live == pytest.approx(3.0)              # alleen de middagrun telt


def test_bestand_met_de_foutmarge_uit_de_naspeelrun_is_bruikbaar():
    s = hybride.spread(pd.Series(dtype=float), path=hybride.SHADOW_PATH.with_name("bestaat-niet.parquet"))
    assert sorted(s) == list(range(1, 8)) and all(len(v) == 39 and (np.diff(v) >= 0).all() for v in s.values())


def test_schaduw_met_18_punten_naast_de_eerste_meting():
    """De kolommen op 18 punten komen erbij; de eerste meting is exact gelijk aan een run zonder."""
    from wattmodel.data import LOCATIONS_DE
    idx = hours("2026-08-01", "2026-11-29")
    w, w_de = _weer(idx, LOCATIONS, 1), _weer(idx, LOCATIONS_DE, 2)
    wind = w_de[[c for c in w_de if c.endswith("wind_speed_100m")]].mean(axis=1)
    rl = (70 - 1.5 * wind).clip(lower=5)                               # de residuele last volgt alleen de extra punten
    known = idx[idx < hours("2026-11-21", "2026-11-22")[0]]
    fund = pd.DataFrame({"load_fc_de": 70000.0, "wind_on_fc_de": (70 - rl) * 1000, "wind_off_fc_de": 0.0,
                         "solar_fc_de": 0.0}, index=idx).loc[known]
    gc_ct = float(hybride.gas_cost(fuels()).iloc[-1])
    prices = pd.Series(curve(rl.loc[known].values, *PARAMS) * gc_ct / 100, index=known)
    target = local_day_index(pd.Timestamp("2026-11-22"))
    boom = pd.DataFrame({"forecast": 0.20, "horizon": 1}, index=target)
    kw = dict(today=pd.Timestamp("2026-11-20", tz=TZ), with_tree=False)
    zonder = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw)
    met = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw,
                         era5_de=w_de.loc[known], weather_de=w_de, spreads={1: np.array([-3.0, 0.0, 3.0])})
    eerste = ["boom", "rl_hat", "curve", "hybride_licht"]
    pd.testing.assert_frame_equal(zonder[eerste], met[eerste])
    assert zonder[["rl_hat18", "curve18", "hybride18_licht"]].isna().all().all()
    assert met["rl_hat18"].notna().all()
    assert (met["rl_hat18"] - rl.reindex(target)).abs().mean() < (met["rl_hat"] - rl.reindex(target)).abs().mean()
    assert (met["curve18"] >= met["curve18_punt"] - 1e-9).all()
    assert met["hybride18_licht"].values == pytest.approx(((met["boom"] + met["curve18"]) / 2).values)


def test_prijsrun_zonder_prijzen_van_morgen_overschrijft_de_middagrun_niet(tmp_path):
    """23 dec 2026: de prijsrun van 13:10 had de prijzen van morgen nog niet (ankerdag = vandaag) en
    overschreef de middagrun van 22 dec, die dezelfde ankerdag en dus dezelfde doeluren had."""
    idx = local_day_index(pd.Timestamp("2026-11-22"))
    sh = pd.DataFrame({"horizon": 1, "boom": 0.20, "curve": 0.30, "boom_rl": 0.22, "hybride_licht": 0.25,
                       "hybride": 0.26, "rl_hat": 50.0, "gasschaal": True}, index=idx)
    path = tmp_path / "s.parquet"
    hybride.record(sh, pd.Timestamp("2026-11-21"), path, now=pd.Timestamp("2026-11-20 13:15", tz=TZ))
    h = hybride.record(sh.assign(hybride=0.40), pd.Timestamp("2026-11-21"), path, now=pd.Timestamp("2026-11-21 13:15", tz=TZ))
    assert len(h) == 48 and set(h["slot"]) == {"middag", "zonder_prijzen"}
    assert (h[h["slot"] == "middag"]["hybride"] == 0.26).all()


def test_oude_schaduwhistorie_zonder_nieuwe_kolommen_blijft_leesbaar(tmp_path):
    path = tmp_path / "schaduw.parquet"
    idx = local_day_index(pd.Timestamp("2026-11-22"))
    oud = pd.DataFrame({"horizon": 1, "anchor_day": "2026-11-21", "run_at": pd.Timestamp("2026-11-21 12:00", tz="UTC"), "slot": "middag",
                        "boom": 0.2, "curve": 0.2, "boom_rl": 0.2, "hybride_licht": 0.2, "hybride": 0.2, "rl_hat": 40.0, "gasschaal": True}, index=idx)
    oud.index.name = "time"
    oud.to_parquet(path)
    nieuw = pd.DataFrame({"horizon": 2, "boom": 0.2, "curve": 0.2, "boom_rl": 0.2, "hybride_licht": 0.2, "hybride": 0.2, "rl_hat": 40.0,
                          "gasschaal": True, "rl_hat18": 41.0, "curve18_punt": 0.21, "curve18": 0.22, "hybride18_licht": 0.21, "hybride18": 0.21}, index=idx)
    h = hybride.record(nieuw, pd.Timestamp("2026-11-20"), path, now=pd.Timestamp("2026-11-19 13:30", tz=TZ))
    assert len(h) == 48 and h["rl_hat18"].notna().sum() == 24
    s = hybride.score(pd.Series(0.24, index=idx), path)
    assert s.loc[1, "hybride18_boven_10ct"] == 0 and np.isnan(s.loc[1, "hybride18_fout"]) and s.loc[2, "hybride18_fout"] == pytest.approx(3.0)


# --- mix van weermodellen (Modelrapport aanvulling 3.12, 11 dec 2026) -----------------------------------

def test_mix_van_weermodellen_naast_de_18_punten():
    """De kolommen van de mix komen erbij; alles wat er al stond is exact gelijk aan een run zonder mix."""
    from wattmodel.data import LOCATIONS_DE
    idx = hours("2026-08-01", "2026-11-29")
    w, w_de = _weer(idx, LOCATIONS, 1), _weer(idx, LOCATIONS_DE, 2)
    wind = w_de[[c for c in w_de if c.endswith("wind_speed_100m")]].mean(axis=1)
    rl = (70 - 1.5 * wind).clip(lower=5)
    known = idx[idx < hours("2026-11-21", "2026-11-22")[0]]
    fund = pd.DataFrame({"load_fc_de": 70000.0, "wind_on_fc_de": (70 - rl) * 1000, "wind_off_fc_de": 0.0,
                         "solar_fc_de": 0.0}, index=idx).loc[known]
    gc_ct = float(hybride.gas_cost(fuels()).iloc[-1])
    prices = pd.Series(curve(rl.loc[known].values, *PARAMS) * gc_ct / 100, index=known)
    target = local_day_index(pd.Timestamp("2026-11-22"))
    boom = pd.DataFrame({"forecast": 0.20, "horizon": 1}, index=target)
    kw = dict(today=pd.Timestamp("2026-11-20", tz=TZ), with_tree=False, era5_de=w_de.loc[known], weather_de=w_de,
              spreads={1: np.array([-3.0, 0.0, 3.0])})
    zonder = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw)
    leeg = w_de.copy()
    leeg.loc[target] = np.nan                                           # een model dat niet ver genoeg reikt
    modellen = {"a": (w, w_de), "b": (w, w_de), "c": (w, leeg)}
    met = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw,
                         weather_models=modellen, spreads_mix={1: np.array([-3.0, 0.0, 3.0])})
    bestaand = [c for c in zonder if "mix" not in c]
    pd.testing.assert_frame_equal(zonder[bestaand], met[bestaand])
    assert zonder[["rl_hat18_mix", "curve18_mix", "hybride18_mix_licht"]].isna().all().all()
    assert met["rl_hat18_mix"].values == pytest.approx(met["rl_hat18"].values)   # twee modellen met hetzelfde weer, het derde telt niet mee
    assert met["curve18_mix"].values == pytest.approx(met["curve18"].values)
    assert met["hybride18_mix_licht"].values == pytest.approx(((met["boom"] + met["curve18_mix"]) / 2).values)
    half = {"a": (w, w_de), "b": (w, w_de * 0.5)}
    mix = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw, weather_models=half)
    assert (mix["rl_hat18_mix"] - met["rl_hat18"]).abs().mean() > 1      # ander weer geeft een andere schatting


def test_foutmarge_van_de_mix_uit_de_naspeelrun_is_bruikbaar():
    s = hybride.spread(pd.Series(dtype=float), path=hybride.SHADOW_PATH.with_name("bestaat-niet.parquet"),
                       seed=hybride.SPREAD_SEED_MIX, col="rl_hat18_mix")
    assert sorted(s) == list(range(1, 8)) and all(len(v) == 39 and (np.diff(v) >= 0).all() for v in s.values())
