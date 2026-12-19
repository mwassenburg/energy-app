"""Eenmalig herstel: de middagrun van 14 december 2026 terug in de voorspel- en schaduwhistorie.

Wat er misging. De reserverun van de GitHub-cron draaide op 15 december om 11:08 (10:12 UTC), ongeveer
een dag te laat. bias.run_slot gaf hem op de klok het slot "middag". Hij had dezelfde ankerdag als de
echte middagrun van 14 december (15 december), dus dezelfde doeluren en dagen vooruit, en record()
bewaart per (uur, dag vooruit, slot) alleen de laatste. Zo verdwenen alle 168 rijen van de echte
middagrun van 14 december, in forecast_history.parquet en in hybride_schaduw.parquet. Sinds de
wijziging in run_slot krijgt een reserverun het slot "reserve" en kan dit niet meer gebeuren.

Wat dit script doet, per bestand:
  1. de rijen van de late run (run_at 15 dec tussen 10:00 en 10:30 UTC, slot middag) krijgen slot "reserve";
  2. de rijen van de echte middagrun van 14 dec komen terug uit commit ee79e19 (Forecast 14 dec 12:21 UTC).
Draait het een tweede keer, dan verandert er niets.

    python experiments/herstel_middag_14dec.py            # uitvoeren (vanuit model/)
    python experiments/herstel_middag_14dec.py --droog    # alleen tonen wat er zou veranderen
"""
from __future__ import annotations

import io
import subprocess
import sys
from pathlib import Path

import pandas as pd

MODEL = Path(__file__).resolve().parents[1]
BRON = "ee79e19"                      # Forecast 2026-12-14 12:21 UTC: de laatste stand met de echte middagrun
LAAT_VAN = pd.Timestamp("2026-12-15 10:00", tz="UTC")
LAAT_TOT = pd.Timestamp("2026-12-15 10:30", tz="UTC")
ECHT_VAN = pd.Timestamp("2026-12-14 11:00", tz="UTC")
ECHT_TOT = pd.Timestamp("2026-12-14 14:00", tz="UTC")
BESTANDEN = ("out/forecast_history.parquet", "data/hybride_schaduw.parquet")


def oud(pad: str) -> pd.DataFrame:
    blob = subprocess.run(["git", "show", f"{BRON}:model/{pad}"], cwd=MODEL, check=True, capture_output=True).stdout
    return pd.read_parquet(io.BytesIO(blob))


def herstel(nu: pd.DataFrame, bron: pd.DataFrame) -> tuple[pd.DataFrame, int, int]:
    """Geeft (hersteld, aantal hernoemde rijen, aantal teruggezette rijen)."""
    h = nu.copy()
    laat = (h["run_at"] >= LAAT_VAN) & (h["run_at"] < LAAT_TOT) & (h["slot"] == "middag")
    h.loc[laat, "slot"] = "reserve"
    echt = bron[(bron["run_at"] >= ECHT_VAN) & (bron["run_at"] < ECHT_TOT) & (bron["slot"] == "middag")]
    al = h[(h["run_at"] >= ECHT_VAN) & (h["run_at"] < ECHT_TOT) & (h["slot"] == "middag")]
    terug = echt if al.empty else echt.iloc[0:0]
    out = pd.concat([h, terug.reindex(columns=h.columns)]).sort_index()
    out.index.name = nu.index.name
    return out, int(laat.sum()), len(terug)


def main(droog: bool = False) -> None:
    for pad in BESTANDEN:
        nu = pd.read_parquet(MODEL / pad)
        out, hernoemd, terug = herstel(nu, oud(pad))
        print(f"{pad}: {hernoemd} rijen van de late run naar 'reserve', {terug} rijen van 14 dec terug; {len(nu)} -> {len(out)} rijen")
        if not droog and (hernoemd or terug):
            out.to_parquet(MODEL / pad)


if __name__ == "__main__":
    main(droog="--droog" in sys.argv)
