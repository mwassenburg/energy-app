import sys, time, requests, pandas as pd
LOC = {"nl_center": (52.10, 5.30), "nl_coast": (52.90, 4.70), "northsea": (54.00, 4.00), "de_north": (53.50, 9.00), "de_south": (48.80, 11.50)}
VARS = ["temperature_2m","wind_speed_100m","shortwave_radiation","cloud_cover"]
out, start, end = sys.argv[1:4]
frames = []
for name,(lat,lon) in LOC.items():
    for lead in range(1, 8):
        hv = ",".join(f"{v}_previous_day{lead}" for v in VARS)
        for attempt in range(5):
            r = requests.get("https://previous-runs-api.open-meteo.com/v1/forecast", params=dict(latitude=lat, longitude=lon, start_date=start, end_date=end, hourly=hv, timezone="UTC"), timeout=90)
            js = r.json()
            if r.status_code == 200 and not js.get("error"): break
            time.sleep(5*(attempt+1))
        else: raise SystemExit(f"fail {name} {lead}: {js}")
        h = js["hourly"]; df = pd.DataFrame({f"{name}_{k}": v for k,v in h.items() if k!="time"}, index=h["time"])
        frames.append(df); time.sleep(0.2)
    print("done", name, flush=True)
pd.concat(frames, axis=1).to_csv(f"{out}/prev_runs_{start}_{end}.csv.gz", index_label="time")
