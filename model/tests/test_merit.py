import numpy as np
import pandas as pd

from wattmodel import merit


def test_gas_cost():
    # 83 EUR/MWh gas, 84 EUR/t CO2: 83/0.55 + 84*0.37 = 182 EUR/MWh = 18,2 ct/kWh
    assert abs(merit.gas_cost(83, 84) - 18.2) < 0.05


def test_fit_recovers_knee():
    rng = np.random.default_rng(0)
    rl = rng.uniform(25, 70, 2000)
    p = merit.curve(rl, 23.0, 0.4, 4.0, 57.0) + rng.normal(0, 1.0, rl.size)
    idx = pd.date_range("2026-10-01", periods=rl.size, freq="1h", tz="Europe/Amsterdam")
    level, slope, extra, knee = merit.fit(pd.DataFrame({"p": p, "rl": rl}, index=idx))
    assert abs(level - 23.0) < 0.5 and abs(slope - 0.4) < 0.05
    assert abs(extra - 4.0) < 0.4 and abs(knee - 57.0) < 1.0


def test_frame_units():
    idx = pd.date_range("2026-12-03", periods=2, freq="1h", tz="UTC")
    f = pd.DataFrame({"load_fc_de": [70000.0, 72000.0], "wind_on_fc_de": [2000.0, 2000.0],
                      "wind_off_fc_de": [1000.0, 1000.0], "solar_fc_de": [np.nan, 0.0]}, index=idx)
    d = merit.frame(pd.Series([0.5, 0.9], index=idx), f)
    assert list(d["rl"]) == [67.0, 69.0] and list(d["p"]) == [50.0, 90.0]
