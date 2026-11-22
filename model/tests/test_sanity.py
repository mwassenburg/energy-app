"""D28: de uitkomstcontrole vóór publicatie.

De maatstaf is het incident van 13 tot 15 oktober 2026: 5 à 9 ct voorspeld terwijl het 16 à 19 ct
werd. Dat moet vallen. Een echte uitschieter in de prijzen zelf (zoals 24 juni 2026, met negatieve
middaguren) moet er juist door, want dan is het de werkelijkheid die vreemd doet, niet het model.
"""
import math

import pandas as pd
import pytest

from wattmodel import sanity

TZ = "Europe/Amsterdam"


def echte_prijzen(dagen: int, waarde: float, tot: str = "2026-10-12 23:00") -> pd.Series:
    einde = pd.Timestamp(tot, tz=TZ)
    idx = pd.date_range(einde - pd.Timedelta(hours=dagen * 24 - 1), einde, freq="h").tz_convert("UTC")
    return pd.Series(waarde, index=idx)


def uitkomst(dag_gemiddelden: list[float], start: str = "2026-10-13") -> dict:
    """Een forecast-document zoals forecast.run het maakt: per dag 24 uur met source "forecast"."""
    hours, days = [], []
    for d, mean in enumerate(dag_gemiddelden):
        dag = pd.Timestamp(start, tz=TZ) + pd.Timedelta(days=d)
        idx = pd.date_range(dag, periods=24, freq="h")
        for h in idx:
            hours.append({"time": h.isoformat(), "price": round(mean, 5), "source": "forecast",
                          "horizon": d + 1, "low": round(mean - 0.02, 5), "high": round(mean + 0.02, 5)})
        days.append({"date": dag.date().isoformat(), "mean": mean, "min": mean, "max": mean})
    return {"hours": hours, "days": days, "week_mean": sum(dag_gemiddelden) / len(dag_gemiddelden)}


def test_normale_week_mag_door():
    prices = echte_prijzen(10, 0.15)
    assert sanity.check(uitkomst([0.14, 0.16, 0.15, 0.13, 0.17, 0.15, 0.16]), prices) == []


def test_de_instorting_van_13_tot_15_oktober_valt():
    """Afgelopen week echt 16 ct, voorspelling 7 ct: dat is geen weer meer."""
    prices = echte_prijzen(10, 0.16)
    problemen = sanity.check(uitkomst([0.05, 0.07, 0.09, 0.07, 0.06, 0.08, 0.07]), prices)
    assert problemen and any("extreem" in p for p in problemen)


def test_een_echte_uitschieterdag_mag_door():
    """24 juni 2026: één dag met diepe middagdalen. Eén dag zakt een weekgemiddelde niet door de grens."""
    prices = echte_prijzen(10, 0.15)
    assert sanity.check(uitkomst([0.15, 0.14, -0.02, 0.16, 0.15, 0.16, 0.15]), prices) == []


def test_nan_valt():
    prices = echte_prijzen(10, 0.15)
    doc = uitkomst([0.15] * 7)
    doc["hours"][5]["price"] = float("nan")
    problemen = sanity.check(doc, prices)
    assert problemen and any("geen prijs" in p for p in problemen)


def test_ontbrekende_prijs_valt():
    prices = echte_prijzen(10, 0.15)
    doc = uitkomst([0.15] * 7)
    doc["hours"][7]["price"] = None
    assert any("geen prijs" in p for p in sanity.check(doc, prices))


@pytest.mark.parametrize("prijs", [-5.0, 9.99])
def test_onmogelijke_prijs_valt(prijs):
    prices = echte_prijzen(10, 0.15)
    doc = uitkomst([0.15] * 7)
    doc["hours"][3]["price"] = prijs
    assert any("geen prijs" in p for p in sanity.check(doc, prices))


def test_band_die_de_prijs_niet_omsluit_valt():
    prices = echte_prijzen(10, 0.15)
    doc = uitkomst([0.15] * 7)
    doc["hours"][0]["low"] = 0.30
    doc["hours"][0]["high"] = 0.40
    assert any("band" in p for p in sanity.check(doc, prices))


def test_week_mean_nan_valt():
    prices = echte_prijzen(10, 0.15)
    doc = uitkomst([0.15] * 7)
    doc["week_mean"] = float("nan")
    assert any("week_mean" in p for p in sanity.check(doc, prices))


def test_daggemiddelde_nan_valt():
    prices = echte_prijzen(10, 0.15)
    doc = uitkomst([0.15] * 7)
    doc["days"][2]["mean"] = float("nan")
    assert any("2026-10-15" in p for p in sanity.check(doc, prices))


def test_te_korte_uitkomst_valt():
    assert sanity.check({"hours": [{"time": "2026-10-13T00:00:00+02:00", "price": 0.1, "source": "forecast"}]}, echte_prijzen(10, 0.15))


def test_sprong_tegenover_de_vorige_run_valt():
    prices = echte_prijzen(10, 0.15)
    vorige = uitkomst([0.15] * 7)
    nu = uitkomst([0.15, 0.15, 0.40, 0.15, 0.15, 0.15, 0.15])
    problemen = sanity.check(nu, prices, vorige)
    assert any("springen" in p for p in problemen)


def test_kleine_schuif_tegenover_de_vorige_run_mag():
    """Vier runs per dag met nieuw weer mogen schuiven; 4 ct is weer, geen fout."""
    prices = echte_prijzen(10, 0.15)
    vorige = uitkomst([0.15] * 7)
    nu = uitkomst([0.19, 0.11, 0.15, 0.17, 0.13, 0.15, 0.16])
    assert sanity.check(nu, prices, vorige) == []


def test_zonder_bekende_prijzen_geen_weekvergelijking():
    """Te weinig echte uren: dan kan de vergelijking niet, en blokkeren we de run niet daarop."""
    assert sanity.check(uitkomst([0.05] * 7), echte_prijzen(1, 0.16)) == []


def test_bekende_epex_uren_tellen_niet_mee_in_de_vergelijking():
    """Alleen de voorspelde uren worden getoetst; de echte prijzen van vandaag staan er al."""
    prices = echte_prijzen(10, 0.15)
    doc = uitkomst([0.15] * 7)
    for h in doc["hours"][:24]:
        h["source"] = "epex"
        h["price"] = 0.9  # een echte, dure dag mag de controle niet laten vallen
        h.pop("low", None)
        h.pop("high", None)
    assert sanity.check(doc, prices) == []


@pytest.mark.parametrize("waarde, aan", [("on", True), ("1", True), ("off", False), ("0", False), ("false", False)])
def test_schakelaar(waarde, aan, monkeypatch):
    monkeypatch.setenv("WATT_SANITY", waarde)
    assert sanity.enabled() is aan


def test_schakelaar_standaard_aan(monkeypatch):
    monkeypatch.delenv("WATT_SANITY", raising=False)
    assert sanity.enabled() is True


def test_nan_in_kwartieren_valt():
    """21 nov 2026: 96 kwartierprijzen NaN in forecast.json, alle API-routes gaven HTTP 500."""
    prices = echte_prijzen(10, 0.15)
    doc = uitkomst([0.15] * 7)
    doc["quarters"] = [{"time": "2026-10-13T00:00:00+02:00", "price": float("nan")},
                       {"time": "2026-10-13T00:15:00+02:00", "price": 0.15}]
    problemen = sanity.check(doc, prices)
    assert problemen and any("kwartierprijzen" in p for p in problemen)
