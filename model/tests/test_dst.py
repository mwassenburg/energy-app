"""Regressietest klokwissel (17 okt 2026: forecast crashte omdat de week over 25 okt liep).

Bouwt de uurlijst zoals forecast.run() dat doet (ISO-tijden in Europe/Amsterdam) voor een week
over de wintertijd- én de zomertijdwissel, en controleert dat de dagindeling en het goedkoopste
venster blijven werken.
"""
import pandas as pd
import pytest

from wattmodel import metrics
from wattmodel.forecast import TZ, _hours_series


def _hours(start_utc: str, days: int = 8):
    idx = pd.date_range(start_utc, periods=days * 24, freq="h", tz="UTC")
    return [{"time": t.tz_convert(TZ).isoformat(), "price": 0.10 + (i % 24) / 100} for i, t in enumerate(idx)]


@pytest.mark.parametrize(
    "start_utc, switch_day, hours_that_day",
    [
        ("2026-10-21 22:00", "2026-10-25", 25),  # wintertijd: 02:00-03:00 komt twee keer voor
        ("2027-03-24 23:00", "2027-03-28", 23),  # zomertijd: 02:00-03:00 bestaat niet
    ],
)
def test_week_over_dst_switch(start_utc, switch_day, hours_that_day):
    hours = _hours(start_utc)
    offsets = {h["time"][-6:] for h in hours}
    assert offsets == {"+01:00", "+02:00"}, "testdata moet beide offsets bevatten"

    series = _hours_series(hours)
    assert isinstance(series.index, pd.DatetimeIndex)
    assert series.index.is_monotonic_increasing and series.index.is_unique
    assert len(series) == len(hours)

    per_day = series.groupby(series.index.normalize()).size()
    assert per_day[pd.Timestamp(switch_day, tz=TZ)] == hours_that_day

    for day, g in series.groupby(series.index.normalize()):
        day_hours = [h for h in hours if h["time"].startswith(day.date().isoformat())]
        assert len(day_hours) == len(g)
        start, mean = metrics.cheapest_window(g, 3)
        if len(g) >= 3:
            assert start in g.index and mean == pytest.approx(g.loc[start:].iloc[:3].mean())


@pytest.mark.parametrize("day, n", [("2026-10-24", 24), ("2026-10-25", 25), ("2026-10-26", 24), ("2027-03-28", 23)])
def test_local_day_index_has_every_hour(day, n):
    """D27: de voorspelling voor 25 okt miste 23:00 (start + 24 uur); op 28 mrt zou 00:00 van de volgende dag meekomen."""
    from wattmodel.model import local_day_index

    idx = local_day_index(pd.Timestamp(day))
    local = idx.tz_convert(TZ)
    assert len(idx) == n
    assert local[0].strftime("%Y-%m-%d %H:%M") == f"{day} 00:00"
    assert local[-1].strftime("%Y-%m-%d %H:%M") == f"{day} 23:00"
    assert idx.is_unique and idx.is_monotonic_increasing
