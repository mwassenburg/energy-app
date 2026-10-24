"""D22: regressietests voor metrics.score en cheapest_window op vaste data.

Hier hangt alles aan: de trefzekerheid in de app (backlog 15), de meting tegenover WattWanneer
(D3) en de drempels van de uitkomstcontrole (D28). Een stille fout hier verandert de cijfers
zonder dat iets omvalt.
"""
import numpy as np
import pandas as pd
import pytest

from wattmodel import metrics

TZ = "Europe/Amsterdam"


def hours(day: str, prices: list[float]) -> pd.Series:
    idx = pd.date_range(pd.Timestamp(f"{day} 00:00", tz=TZ), periods=len(prices), freq="h").tz_convert("UTC")
    return pd.Series(prices, index=idx)


def test_cheapest_window_vindt_het_laagste_blok():
    # dal van 3 uur vanaf 03:00
    p = [0.20] * 24
    p[3] = p[4] = p[5] = 0.05
    s = hours("2026-06-01", p)
    start, mean = metrics.cheapest_window(s, 3)
    assert start.tz_convert(TZ).hour == 3
    assert mean == pytest.approx(0.05)


def test_cheapest_window_te_korte_reeks():
    start, mean = metrics.cheapest_window(hours("2026-06-01", [0.1, 0.2]), 3)
    assert pd.isna(start) and np.isnan(mean)


def test_cheapest_window_eerste_bij_gelijkspel():
    """Twee identieke dalen: de eerste wint, zodat de uitkomst niet van de sorteerorde afhangt."""
    p = [0.20] * 24
    for i in (2, 3, 4, 14, 15, 16):
        p[i] = 0.05
    start, _ = metrics.cheapest_window(hours("2026-06-01", p), 3)
    assert start.tz_convert(TZ).hour == 2


def test_score_perfecte_voorspelling():
    a = hours("2026-06-01", [0.10 + i / 100 for i in range(24)])
    r = metrics.score(a, a)
    assert r["n_hours"] == 24
    assert r["mae"] == pytest.approx(0.0)
    assert r["bias"] == pytest.approx(0.0)
    assert r["within5"] == pytest.approx(1.0)
    assert r["direction"] == pytest.approx(1.0)
    assert r["bullseye"] == pytest.approx(1.0)
    assert r["bullseye_1h"] == pytest.approx(1.0)
    assert r["window_dh"] == pytest.approx(0.0)
    assert r["window_cost"] == pytest.approx(0.0)
    assert r["n_days"] == 1


def test_score_vaste_afwijking():
    a = hours("2026-06-01", [0.10] * 24)
    f = a + 0.03
    r = metrics.score(f, a)
    assert r["mae"] == pytest.approx(0.03)
    assert r["bias"] == pytest.approx(0.03)   # positief = wij voorspelden te hoog
    assert r["rmse"] == pytest.approx(0.03)
    assert r["within5"] == pytest.approx(1.0)  # 3 ct ligt binnen 5 ct


def test_score_venster_een_uur_ernaast():
    """Het echte dal ligt 03:00-06:00, wij voorspellen 04:00-07:00: geen bullseye, wel binnen 1 uur."""
    actual = [0.20] * 24
    for i in (3, 4, 5):
        actual[i] = 0.05
    fc = [0.20] * 24
    for i in (4, 5, 6):
        fc[i] = 0.05
    a, f = hours("2026-06-01", actual), hours("2026-06-01", fc)
    r = metrics.score(f, a)
    assert r["bullseye"] == pytest.approx(0.0)
    assert r["bullseye_1h"] == pytest.approx(1.0)
    assert r["window_dh"] == pytest.approx(1.0)
    # Wat de gebruiker extra betaalt door in ons venster te laden: (0,05+0,05+0,20)/3 - 0,05 = 5 ct
    assert r["window_cost"] == pytest.approx(0.05, abs=1e-9)


def test_score_korte_dag_telt_niet_als_dag():
    """Een dag met minder dan 23 uur gaat niet mee in bullseye; anders vertekent een halve dag de reeks."""
    a = hours("2026-06-01", [0.10] * 12)
    r = metrics.score(a, a)
    assert r["n_days"] == 0
    assert np.isnan(r["bullseye"])
    assert r["n_hours"] == 12  # de uurcijfers blijven wel kloppen


def test_score_leeg():
    assert metrics.score(pd.Series(dtype="float64"), pd.Series(dtype="float64")) == {}


def test_score_laat_nan_vallen():
    a = hours("2026-06-01", [0.10] * 24)
    f = a.copy()
    f.iloc[5] = np.nan
    r = metrics.score(f, a)
    assert r["n_hours"] == 23
