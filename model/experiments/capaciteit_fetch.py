"""Eenmalig: uitvalmeldingen van centrales (ENTSO-E 15.1) ophalen voor de test "beschikbare capaciteit boven de knik".

Haalt voor Duitsland (DE-LU) en Nederland de meldingen op van productie-eenheden (A77) en opwekeenheden (A80) die de
periode raken, en bewaart ze ongewijzigd als tabel. Draait in GitHub Actions omdat het ENTSO-E-token daar staat.

    ENTSOE_TOKEN=... python experiments/capaciteit_fetch.py 2026-08-01 2026-12-18 experiments/data/uitval.parquet
"""
import os
import sys

import pandas as pd
from entsoe import EntsoePandasClient

start, end, out = pd.Timestamp(sys.argv[1], tz="UTC"), pd.Timestamp(sys.argv[2], tz="UTC"), sys.argv[3]
client = EntsoePandasClient(api_key=os.environ["ENTSOE_TOKEN"])
frames = []
for zone in ("DE_LU", "NL"):
    for doc, call in (("A80", client.query_unavailability_of_generation_units),
                      ("A77", client.query_unavailability_of_production_units)):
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
d = pd.concat(frames, ignore_index=True)
for c in d.columns:
    if d[c].dtype == object:
        d[c] = d[c].astype(str)
d = d.drop_duplicates()
d.to_parquet(out)
print("klaar", len(d), "regels;", d.groupby(["zone", "doc"]).size().to_dict())
