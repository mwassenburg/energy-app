"""Nederlandse residuele last uit NED als opslag onder de knik (schaduwkolom hybride18_nl, aanvulling 3.14).

Wat vast moet liggen: boven de knik verandert de curve niet, de opslag schaalt mee met gas, de NED-reeks
wordt alleen met al bekende uren op ENTSO-E-schaal gebracht, en alles wat er al in de schaduw stond blijft
exact gelijk."""
import json

import numpy as np
import pandas as pd
import pytest

from wattmodel import hybride, ned
from wattmodel.data import LOCATIONS, LOCATIONS_DE
from wattmodel.merit import curve
from wattmodel.model import local_day_index

from test_hybride import PARAMS, TZ, _weer, fuels, hours


END = hours("2026-11-21", "2026-11-22")[0]


def _markt(b_true=0.02):
    """Prijs = curve op de Duitse residuele last, plus b * (NL - 10) onder de knik, maal de gaskostprijs."""
    rng = np.random.default_rng(3)
    idx = hours("2026-08-01", "2026-11-21")
    rl = pd.Series(46 + 22 * np.sin(np.arange(len(idx)) / 9.0), index=idx)
    nl = pd.Series(10 + 3 * rng.standard_normal(len(idx)), index=idx)
    gc_ct = float(hybride.gas_cost(fuels()).iloc[-1])
    y = curve(rl.values, *PARAMS) + np.where(rl.values < PARAMS[3], b_true * (nl.values - 10), 0)
    return pd.Series(y * gc_ct / 100, index=idx), rl, nl


def test_opslag_vindt_de_sterkte_terug():
    prices, rl, nl = _markt()
    b, mean = hybride.fit_opslag(prices, rl, nl, PARAMS, hybride.gas_series(fuels(), pd.Timestamp("2026-11-20")), END)
    assert b == pytest.approx(0.02, abs=2e-3) and mean == pytest.approx(10, abs=0.3)


def test_geen_opslag_als_nl_niets_uitmaakt():
    prices, rl, nl = _markt(b_true=0.0)
    b, _ = hybride.fit_opslag(prices, rl, nl, PARAMS, hybride.gas_series(fuels(), pd.Timestamp("2026-11-20")), END)
    assert abs(b) < 1e-3


def test_opslag_alleen_onder_de_knik_en_niet_zonder_nl():
    idx = hours("2026-11-22", "2026-11-23")[:4]
    value = pd.Series(0.20, index=idx)
    rl_hat = pd.Series([40.0, 56.9, 57.1, 40.0], index=idx)
    x = pd.Series([14.0, 14.0, 14.0, np.nan], index=idx)
    out = hybride.apply_opslag(value, rl_hat, x, PARAMS, 18.0, 0.02, 10.0)
    assert out.iloc[0] == pytest.approx(0.20 + 0.02 * 4 * 18 / 100)
    assert out.iloc[1] == pytest.approx(out.iloc[0])
    assert out.iloc[2] == 0.20 and out.iloc[3] == 0.20                  # boven de knik, en zonder NL: gelijk


def test_residuele_last_uit_een_snapshot():
    t = "2026-12-12T10:00:00+00:00"
    ser = {"load": {t: 15e6}, "wind": {t: 2e6}, "wind_offshore": {t: 3e6}, "solar": {t: 4e6}, "gas_power": {t: 1e6}}
    assert ned.residual_load(ser).iloc[0] == pytest.approx(6.0)
    del ser["wind_offshore"]
    assert ned.residual_load(ser).iloc[0] == pytest.approx(9.0)          # ontbrekende zee telt als 0


def _snap(path, day, value_gw):
    idx = pd.date_range(pd.Timestamp(day, tz=TZ), periods=72, freq="h").tz_convert("UTC")
    ser = {"load": {t.isoformat(): value_gw * 1e6 for t in idx}, "wind": {t.isoformat(): 0 for t in idx}}
    (path / f"{day}.json").write_text(json.dumps({"series": ser}))


def test_verschil_met_entsoe_alleen_uit_bekende_uren(tmp_path, monkeypatch):
    monkeypatch.setattr(ned, "NED_DIR", tmp_path)
    ent = pd.Series(10.0, index=hours("2026-11-01", "2026-11-30"))
    for d in ("2026-11-17", "2026-11-18", "2026-11-19"):
        _snap(tmp_path, d, 9.0)
    _snap(tmp_path, "2026-11-20", 0.0)                                   # gemaakt na de run van 20 nov: telt niet
    assert ned.offset(ent, pd.Timestamp("2026-11-20 13:30", tz=TZ).tz_convert("UTC")) == pytest.approx(1.0)
    assert np.isnan(ned.offset(ent, pd.Timestamp("2026-11-19 03:00", tz=TZ).tz_convert("UTC")))   # te weinig uren


def test_schaduw_met_nl_naast_de_bestaande_kolommen():
    idx = hours("2026-08-01", "2026-11-29")
    w, w_de = _weer(idx, LOCATIONS, 1), _weer(idx, LOCATIONS_DE, 2)
    wind = w_de[[c for c in w_de if c.endswith("wind_speed_100m")]].mean(axis=1)
    rl = (70 - 1.5 * wind).clip(lower=5)
    nl = pd.Series(10 + 3 * np.sin(np.arange(len(idx)) / 5.0), index=idx)
    known = idx[idx < hours("2026-11-21", "2026-11-22")[0]]
    fund = pd.DataFrame({"load_fc_de": 70000.0, "wind_on_fc_de": (70 - rl) * 1000, "wind_off_fc_de": 0.0, "solar_fc_de": 0.0,
                         "load_fc_nl": nl * 1000, "wind_on_fc_nl": 0.0, "wind_off_fc_nl": 0.0, "solar_fc_nl": 0.0}, index=idx).loc[known]
    gc_ct = float(hybride.gas_cost(fuels()).iloc[-1])
    y = curve(rl.loc[known].values, *PARAMS) + np.where(rl.loc[known].values < PARAMS[3], 0.02 * (nl.loc[known].values - 10), 0)
    prices = pd.Series(y * gc_ct / 100, index=known)
    target = local_day_index(pd.Timestamp("2026-11-22"))
    boom = pd.DataFrame({"forecast": 0.20, "horizon": 1}, index=target)
    kw = dict(today=pd.Timestamp("2026-11-20", tz=TZ), with_tree=False, era5_de=w_de.loc[known], weather_de=w_de,
              spreads={1: np.array([-3.0, 0.0, 3.0])})
    zonder = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw)
    met = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund, fuels(), **kw, rl_nl=nl)
    bestaand = [c for c in zonder if not c.endswith("_nl") and c != "rl_nl_ned"]
    pd.testing.assert_frame_equal(zonder[bestaand], met[bestaand])
    assert zonder[["rl_nl_ned", "curve18_nl", "hybride18_nl"]].isna().all().all()
    boven = met["rl_hat18"] >= PARAMS[3] + 2                             # ruim boven de knik van de geijkte curve
    onder = met["rl_hat18"] < 50
    assert (met.loc[boven, "curve18_nl"] == met.loc[boven, "curve18"]).all()
    assert onder.any() and (met.loc[onder, "curve18_nl"] != met.loc[onder, "curve18"]).any()
    zonder_fund = hybride.shadow(prices, w.loc[known], w, pd.Timestamp("2026-11-21"), boom, fund.drop(columns="load_fc_nl"),
                                 fuels(), **kw, rl_nl=nl)
    assert zonder_fund["curve18_nl"].isna().all() and zonder_fund["curve18"].notna().all()   # fout in NL raakt de rest niet
