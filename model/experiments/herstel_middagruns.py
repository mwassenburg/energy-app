"""Eenmalig herstel: middagruns die door een latere run zijn overschreven, terug in de voorspel- en schaduwhistorie.

Wat er misging. record() in bias.py en hybride.py houdt per (uur, dag vooruit, slot) alleen de laatste rij.
Een run met slot middag of avond die de prijzen van morgen nog niet had, kreeg de ankerdag van vandaag:
dezelfde ankerdag, en dus dezelfde doeluren per dag vooruit, als de run van gisteren met hetzelfde slot.
Die verdween daardoor helemaal (168 rijen). Twee oorzaken:
  - een te late reserverun van de GitHub-cron (15 dec 2026, 10:12 UTC), die op de klok "middag" kreeg;
  - een prijsrun of vangnetrun voordat de prijzen van morgen binnen waren (18, 23 en 31 dec 2026, 1 jan 2027,
    en eerder in oktober, november en december).
Sinds bias.run_slot en bias.record_slot krijgen die runs het slot "reserve" of "zonder_prijzen".

Wat dit script doet, per bestand:
  1. elke run met slot middag of avond en ankerdag = rundag krijgt het slot "zonder_prijzen"
     (de reserverun van 15 dec: "reserve");
  2. de run die hij overschreef (zelfde slot en ankerdag, een dag eerder gemaakt) komt terug uit de
     laatste commit van dat bestand van vóór de overschrijvende run.
Draait het een tweede keer, dan verandert er niets. Vraagt git-historie tot de oudste overschreven run
(git fetch --shallow-since=2026-10-20 origin main in een ondiepe kloon).

    python experiments/herstel_middagruns.py            # uitvoeren (vanuit model/)
    python experiments/herstel_middagruns.py --droog    # alleen tonen wat er zou veranderen
"""
from __future__ import annotations

import io
import subprocess
import sys
from functools import lru_cache
from pathlib import Path

import pandas as pd

MODEL = Path(__file__).resolve().parents[1]
TZ = "Europe/Amsterdam"
BESTANDEN = ("out/forecast_history.parquet", "data/hybride_schaduw.parquet")
RESERVE = (pd.Timestamp("2026-12-15 10:00", tz="UTC"), pd.Timestamp("2026-12-15 10:30", tz="UTC"))
ZOEK_COMMITS = 12                     # zoveel commits van het bestand terug zoeken naar de overschreven run


def git(*args: str) -> bytes:
    return subprocess.run(["git", *args], cwd=MODEL.parent, check=True, capture_output=True).stdout


@lru_cache(maxsize=None)
def commits(pad: str) -> list[tuple[pd.Timestamp, str]]:
    """(committijd, hash) van alle commits die het bestand raken, nieuwste eerst."""
    out = git("log", "--format=%cI %H", "origin/main", "--", f"model/{pad}").decode().split("\n")
    return [(pd.Timestamp(r.split()[0]).tz_convert("UTC"), r.split()[1]) for r in out if r.strip()]


@lru_cache(maxsize=None)
def versie(pad: str, sha: str) -> pd.DataFrame:
    return pd.read_parquet(io.BytesIO(git("show", f"{sha}:model/{pad}")))


def overschrijvers(h: pd.DataFrame) -> pd.DataFrame:
    """Eén regel per run met slot middag of avond waarvan de ankerdag de rundag is."""
    h = h[h["run_at"].notna() & h["slot"].isin(["middag", "avond"])]
    rundag = pd.to_datetime(h["run_at"]).dt.tz_convert(TZ).dt.date.astype(str)
    h = h[h["anchor_day"].astype(str) == rundag]
    return h.drop_duplicates(["run_at", "slot"])[["run_at", "slot", "anchor_day"]].reset_index(drop=True)


def zoek_overschreven(pad: str, run_at: pd.Timestamp, slot: str, anker: str) -> pd.DataFrame:
    """De rijen van de run die `run_at` overschreef, uit de laatste commit van vóór `run_at`."""
    eerder = [sha for t, sha in commits(pad) if t < run_at][:ZOEK_COMMITS]
    for sha in eerder:
        oud = versie(pad, sha)
        if "slot" not in oud or "run_at" not in oud:
            continue
        g = oud[(oud["slot"] == slot) & (oud["anchor_day"].astype(str) == anker) & oud["run_at"].notna()]
        g = g[pd.to_datetime(g["run_at"]).dt.tz_convert(TZ).dt.date.astype(str) < anker]
        if not g.empty:
            return g[g["run_at"] == g["run_at"].max()]
    return pd.DataFrame()


def herstel(pad: str, nu: pd.DataFrame) -> tuple[pd.DataFrame, list[str]]:
    h = nu.copy()
    terug, verslag = [], []
    for r in overschrijvers(h).itertuples():
        run_at = pd.Timestamp(r.run_at)
        label = "reserve" if RESERVE[0] <= run_at < RESERVE[1] else "zonder_prijzen"
        m = (h["run_at"] == r.run_at) & (h["slot"] == r.slot)
        h.loc[m, "slot"] = label
        oud = zoek_overschreven(pad, run_at, r.slot, str(r.anchor_day))
        if oud.empty:
            verslag.append(f"  {run_at:%Y-%m-%d %H:%M} UTC {r.slot} anker {r.anchor_day}: {int(m.sum())} rijen -> {label}; overschreven run niet gevonden")
            continue
        al = (h["run_at"] == oud["run_at"].iloc[0]).any()
        if not al:
            terug.append(oud.reindex(columns=h.columns))
        verslag.append(f"  {run_at:%Y-%m-%d %H:%M} UTC {r.slot} anker {r.anchor_day}: {int(m.sum())} rijen -> {label}; "
                       f"run {pd.Timestamp(oud['run_at'].iloc[0]):%Y-%m-%d %H:%M} UTC ({len(oud)} rijen) {'staat er al' if al else 'terug'}")
    out = pd.concat([h, *terug]).sort_index() if terug else h
    out.index.name = nu.index.name
    return out, verslag


def main(droog: bool = False) -> None:
    for pad in BESTANDEN:
        nu = pd.read_parquet(MODEL / pad)
        out, verslag = herstel(pad, nu)
        print(f"{pad}: {len(nu)} -> {len(out)} rijen")
        print("\n".join(verslag) or "  niets te doen")
        if not droog and verslag:
            out.to_parquet(MODEL / pad)


if __name__ == "__main__":
    main(droog="--droog" in sys.argv)
