"""Residuele last van de buurlanden als opslag op de curve, alleen onder de knik (hybride18_buren, voorstel 3.14).

Wat vast moet liggen: boven de knik verandert er niets, de opslag vindt een echte samenhang terug zonder de
schaarse uren mee te tellen, en alles wat er al in de schaduw stond blijft exact gelijk.
"""
import numpy as np
import pandas as pd
import pytest

from wattmodel import hybride
from wattmodel.data import LOCATIONS, LOCATIONS_BUREN, LOCATIONS_DE
from wattmodel.merit import curve
from wattmodel.model import local_day_index

from test_hybride import PARAMS, TZ, _weer, fuels, hours


def test_residuele_last_buren_telt_de_landen_op_en_laat_een_gat_leeg():
    idx = hours("2026-11-20", "2026-11-21")[:2]
    ec = pd.DataFrame({f"{c}_{k}": v for c in hybride.BUREN for k, v in (("load", 20.0), ("wind_on", 3.0), ("solar", 1.0))}, index=idx)
    ec["nl_wind_off"] = 2.0
    ec.loc[idx[1], "at_load"] = np.nan
    r = hybride.residual_load_buren(ec)
    assert r.loc[idx[0]] == pytest.approx(4 * 16.0 - 2.0)
    assert idx[1] not in r.index


def _markt(b_echt: float):
    """Prijs (ratio tot de gaskostprijs) volgt de curve, plus b_echt * (x - 60) onder de knik en een grote ruis
    boven de knik die met x samenhangt: die mag de ijking niet beïnvloeden."""
    idx = hours("2026-09-10", "2026-11-21")
    n = np.arange(len(idx))
    rl = pd.Series(46 + 22 * np.sin(n / 9.0), index=idx)
    x = pd.Series(60 + 15 * np.sin(n / 5.3), index=idx)
    y = curve(rl.values, *PARAMS) + np.where(rl < PARAMS[3], b_echt * (x - 60), 0.5 * (x - 60))
    gc = hybride.gas_cost(fuels())
    day = pd.DatetimeIndex(idx.tz_convert(TZ).date) - pd.Timedelta(days=1)
    return pd.Series(y * gc.reindex(day).values / 100, index=idx), rl, x, gc


def test_opslag_vindt_de_samenhang_onder_de_knik_terug():
    prices, rl, x, gc = _markt(0.01)
    end = hours("2026-11-21", "2026-11-22")[0]
    b, xm = hybride.fit_opslag(prices, rl, x, PARAMS, gc, end)
    assert b == pytest.approx(0.01, rel=0.05)
    assert xm == pytest.approx(60, abs=1)


def test_zonder_samenhang_geen_opslag_en_te_weinig_uren_ook_niet():
    prices, rl, x, gc = _markt(0.0)
    end = hours("2026-11-21", "2026-11-22")[0]
    assert hybride.fit_opslag(prices, rl, x, PARAMS, gc, end)[0] == pytest.approx(0, abs=1e-3)
    assert hybride.fit_opslag(prices, rl, x, PARAMS, gc, end, window_days=5) == (0.0, 0.0)


def test_boven_de_knik_blijft_de_curve_gelijk():
    idx = hours("2026-11-22", "2026-11-23")[:4]
    value = pd.Series([0.20, 0.25, 0.60, 0.20], index=idx)
    rl_hat = pd.Series([40.0, 56.9, 60.0, 30.0], index=idx)
    x_hat = pd.Series([80.0, 80.0, 80.0, np.nan], index=idx)
    out = hybride.apply_opslag(value, rl_hat, x_hat, PARAMS, 18.0, 0.01, 60.0)
    assert out.iloc[0] == pytest.approx(0.20 + 0.01 * 20 * 18.0 / 100)
    assert out.iloc[1] == pytest.approx(0.25 + 0.01 * 20 * 18.0 / 100)
    assert out.iloc[2] == 0.60          # boven de knik
    assert out.iloc[3] == 0.20          # geen schatting voor de buren


def test_schaduw_met_buren_naast_de_bestaande_kolommen():
    idx = hours("2026-08-01", "2026-11-29")
    w, w_de, w_bu = _weer(idx, LOCATIONS, 1), _weer(idx, LOCATIONS_DE, 2), _weer(idx, LOCATIONS_BUREN, 3)
    wind = w_de[[c for c in w_de if c.endswith("wind_speed_100m")]].mean(axis=1)
    rl = (70 - 1.5 * wind).clip(lower=5)
    rl_bu = 90 - 1.5 * w_bu[[c for c in w_bu if c.endswith("wind_speed_100m")]].mean(axis=1)
    known = idx[idx < hours("2026-11-21", "2026-11-22")[0]]
    fund = pd.DataFrame({"load_fc_de": 70000.0, "wind_on_fc_de": (70 - rl) * 1000, "wind_off_fc_de": 0.0,
                         "solar_fc_de": 0.0}, index=idx).loc[known]
    gc_ct = float(hybride.gas_cost(fuels()).iloc[-1])
    prices = pd.Series((curve(rl.loc[known].values, *PARAMS) + np.where(rl.loc[known] < 57, 0.01 * (rl_bu.loc[known] - 60), 0))
                       * gc_ct / 100, index=known)
    target = local_day_index(pd.Timestamp("2026-11-22"))
    boom = pd.DataFrame({"forecast": 0.20, "horizon": 1}, index=target)
    kw = dict(today=pd.Timestamp("2026-11-20", tz=TZ), with_tree=False, era5_de=w_de.loc[known], weather_de=w_de,
              spreads={1: np.array([-3.0, 0.0, 3.0])})
    zonder = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw)
    met = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw,
                         era5_buren=w_bu.loc[known], weather_buren=w_bu, rl_buren=rl_bu.loc[known])
    bestaand = [c for c in zonder if "buren" not in c]
    pd.testing.assert_frame_equal(zonder[bestaand], met[bestaand])
    assert zonder[["rl_buren_hat", "curve18_buren"]].isna().all().all()
    assert met["rl_buren_hat"].notna().all()
    po, _, _ = hybride.curve_params(prices, rl.loc[known], fuels(), pd.Timestamp("2026-11-20"))
    boven = met["rl_hat18"] >= po[3]
    assert (met.loc[boven, "curve18_buren"] == met.loc[boven, "curve18"]).all()
    assert (met.loc[~boven, "curve18_buren"] != met.loc[~boven, "curve18"]).any()
    assert met["hybride18_buren"].isna().all()                          # zonder tweede boommodel geen hybride


def test_oude_schaduwhistorie_zonder_burenkolommen_blijft_leesbaar(tmp_path):
    """Na de eerste run met de buren staan de nieuwe kolommen leeg in de oude regels; score() rekent gewoon door."""
    path = tmp_path / "schaduw.parquet"
    idx = local_day_index(pd.Timestamp("2026-11-22"))
    oud = pd.DataFrame({c: 0.2 for c in hybride.VARIANTS if "buren" not in c}, index=idx).assign(horizon=1, hybride18=0.21)
    hybride.record(oud, pd.Timestamp("2026-11-21"), path, now=pd.Timestamp("2026-11-21 13:30", tz=TZ))
    s = hybride.score(pd.Series(0.24, index=idx), path)
    assert np.isnan(s.loc[1, "hybride18_buren_fout"]) and s.loc[1, "hybride18_fout"] == pytest.approx(3.0)
