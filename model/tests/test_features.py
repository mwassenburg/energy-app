"""D22: regressietests voor lag_features.

Hier zat het incident van 10 oktober 2026: energy-charts leverde die dag twee dagen te laat, de
lagfeatures werden NaN of leenden een verkeerde dag, en de voorspellingen voor 13 tot 15 oktober
zakten ~10 ct onderuit. Twee dingen moeten daarom vaststaan:

  * geen enkele feature gebruikt een prijs van ná de ankerdag (anders leert het model van de toekomst);
  * één ontbrekende dag maakt de weekgemiddelden niet NaN.
"""
import numpy as np
import pandas as pd

from wattmodel.features import lag_features

TZ = "Europe/Amsterdam"


def series(days: int = 40, start: str = "2026-09-01") -> pd.Series:
    """Prijzen die per uur strikt stijgen, zodat elke waarde zijn eigen uur verraadt."""
    idx = pd.date_range(pd.Timestamp(f"{start} 00:00", tz=TZ), periods=days * 24, freq="h").tz_convert("UTC")
    return pd.Series(np.arange(len(idx), dtype="float64") / 1000, index=idx)


def day_index(day: str) -> pd.DatetimeIndex:
    return pd.date_range(pd.Timestamp(f"{day} 00:00", tz=TZ), periods=24, freq="h").tz_convert("UTC")


def test_geen_prijs_van_na_de_ankerdag():
    """Voor doeldag D en horizon k mag niets uit de reeks ná D-k komen (de ankerdag is D-k)."""
    p = series()
    target = "2026-09-30"
    for k in (1, 3, 7):
        anchor_end = pd.Timestamp(f"{target} 00:00", tz=TZ) - pd.Timedelta(days=k - 1)  # einde ankerdag = 00:00 van D-k+1
        # Alles vanaf het einde van de ankerdag weglaten: de features mogen daar niet van afhangen.
        trimmed = p[p.index < anchor_end.tz_convert("UTC")]
        full = lag_features(p, day_index(target), k)
        cut = lag_features(trimmed, day_index(target), k)
        pd.testing.assert_frame_equal(full, cut, check_exact=False, atol=1e-9)


def test_ankerdag_zelfde_uur_komt_k_dagen_eerder():
    p = series()
    k = 2
    f = lag_features(p, day_index("2026-09-20"), k)
    verwacht = p.reindex(day_index("2026-09-20") - pd.Timedelta(days=k)).values
    assert np.allclose(f["p_anchor_same_hour"].values, verwacht, atol=1e-6)


def test_een_ontbrekende_dag_geeft_geen_nan_in_de_weekgemiddelden():
    """Het prijsgat van 10 okt: de weekgemiddelden moeten een missende dag overleven (D9)."""
    p = series()
    gat = pd.Timestamp("2026-09-18", tz=TZ)
    met_gat = p[(p.index < gat.tz_convert("UTC")) | (p.index >= (gat + pd.Timedelta(days=1)).tz_convert("UTC"))]
    f = lag_features(met_gat, day_index("2026-09-25"), 1)
    for col in ("p_week_same_hour_mean", "p_3w_same_hour_mean", "p_prev_week_same_hour", "p_week_mean"):
        assert f[col].notna().all(), col


def test_horizon_staat_in_de_features():
    f = lag_features(series(), day_index("2026-09-20"), 5)
    assert (f["horizon"] == 5).all()


def test_rijen_en_index_komen_overeen_met_de_doeldag():
    idx = day_index("2026-09-20")
    f = lag_features(series(), idx, 1)
    assert len(f) == len(idx)
    assert f.index.equals(idx)


def test_klokwisseldag_houdt_25_uur():
    """D27: 25 oktober 2026 heeft 25 lokale uren; de features mogen er geen 24 van maken."""
    from wattmodel.model import local_day_index

    idx = local_day_index(pd.Timestamp("2026-10-25"))
    f = lag_features(series(days=80, start="2026-09-15"), idx, 1)
    assert len(f) == 25
    assert f.index.is_unique and f.index.is_monotonic_increasing
