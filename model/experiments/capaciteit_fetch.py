"""Eenmalig: uitvalmeldingen van centrales (ENTSO-E 15.1) ophalen voor de test "beschikbare capaciteit boven de knik".

Haalt voor Duitsland (DE-LU) en Nederland de meldingen op van productie-eenheden (A77) en opwekeenheden (A80) die de
periode raken, en bewaart ze ongewijzigd als tabel. Draait in GitHub Actions omdat het ENTSO-E-token daar staat.

    ENTSOE_TOKEN=... python experiments/capaciteit_fetch.py 2026-08-01 2026-12-18 experiments/data/uitval_DE_LU_A80.parquet DE_LU A80
"""
import os
import sys

import pandas as pd
from entsoe import EntsoePandasClient

start, end, out = pd.Timestamp(sys.argv[1], tz="UTC"), pd.Timestamp(sys.argv[2], tz="UTC"), sys.argv[3]
client = EntsoePandasClient(api_key=os.environ["ENTSOE_TOKEN"])
frames = []


def save() -> pd.DataFrame:
    d = pd.concat(frames, ignore_index=True)
    for c in d.columns:
        if d[c].dtype == object:
            d[c] = d[c].astype(str)
    d = d.drop_duplicates()
    os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
    d.to_parquet(out)
    return d


CALLS = {"A80": client.query_unavailability_of_generation_units, "A77": client.query_unavailability_of_production_units}
for zone in (sys.argv[4],):
    for doc, call in ((sys.argv[5], CALLS[sys.argv[5]]),):
        for a in pd.date_range(start, end, freq="7D"):
            b = min(a + pd.Timedelta(days=7), end)
            if a >= b:
                continue
            try:
                df = call(zone, start=a, end=b)
            except Exception as e:  # noqa: BLE001  (geen data in een week mag de rest niet stoppen)
                print(zone, doc, a.date(), "geen data of fout:", type(e).__name__, flush=True)
                continue
            df = df.reset_index()
            df["zone"], df["doc"] = zone, doc
            frames.append(df)
            print(zone, doc, a.date(), len(df), flush=True)
            save()   # na elke week opslaan: een afgebroken run levert dan toch de data tot dan toe
print("klaar", len(save()), "regels")
