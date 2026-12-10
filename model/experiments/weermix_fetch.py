"""Verwachtingen van toen (Open-Meteo previous-runs, lead 1..7) per weermodel voor de 18 punten.
    python fetch_models.py <start> <end> <uit.parquet>"""
import sys, time, requests, pandas as pd
LOC = {"nl_center": (52.10, 5.30), "nl_coast": (52.90, 4.70), "northsea": (54.00, 4.00), "de_north": (53.50, 9.00), "de_south": (48.80, 11.50),
       "de_sh": (54.5, 9.0), "de_nds": (53.2, 7.6), "de_mv": (53.8, 12.2), "de_bb": (52.8, 13.0), "de_st": (52.0, 11.6),
       "de_nrw": (51.6, 8.6), "de_rp": (49.9, 7.4), "de_bight": (54.3, 6.8), "de_baltic": (54.8, 13.8),
       "de_bw": (48.7, 9.2), "de_fr": (49.5, 11.1), "de_sn": (51.3, 12.4), "de_he": (50.1, 8.7)}
VARS = ["temperature_2m", "wind_speed_100m", "shortwave_radiation", "cloud_cover"]
MODELS = "best_match,ecmwf_ifs025,gfs_seamless,icon_seamless"
start, end, out = sys.argv[1:4]
def get(p):
    for a in range(8):
        try:
            r = requests.get("https://previous-runs-api.open-meteo.com/v1/forecast", params=p, timeout=180); js = r.json()
            if r.status_code == 200 and not (isinstance(js, dict) and js.get("error")): return js
            print("retry", r.status_code, str(js)[:120], flush=True)
        except Exception as e: print("err", e, flush=True)
        time.sleep(20 * (a + 1))
    raise SystemExit("fail")
fr = []
for n, (la, lo) in LOC.items():
    for lead in range(1, 8):
        js = get(dict(latitude=la, longitude=lo, start_date=start, end_date=end, hourly=",".join(f"{v}_previous_day{lead}" for v in VARS), models=MODELS, timezone="UTC"))
        h = js["hourly"]
        fr.append(pd.DataFrame({f"{n}_{k}": v for k, v in h.items() if k != "time"}, index=pd.to_datetime(h["time"], utc=True)).astype("float32")); time.sleep(0.5)
    print("klaar", n, flush=True)
pd.concat(fr, axis=1).to_parquet(out)
