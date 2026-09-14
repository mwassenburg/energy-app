import sys, time, json, datetime as dt, requests, pandas as pd
LOC = {"nl_center": (52.10, 5.30), "nl_coast": (52.90, 4.70), "northsea": (54.00, 4.00), "de_north": (53.50, 9.00), "de_south": (48.80, 11.50)}
VARS = "temperature_2m,wind_speed_100m,shortwave_radiation,cloud_cover"
out = sys.argv[1]
for y in [int(a) for a in sys.argv[2:]]:
    end = min(dt.date(y,12,31), dt.date.today())
    frames = []
    for name,(lat,lon) in LOC.items():
        for attempt in range(5):
            r = requests.get("https://archive-api.open-meteo.com/v1/archive", params=dict(latitude=lat, longitude=lon, start_date=f"{y}-01-01", end_date=end.isoformat(), hourly=VARS, timezone="UTC"), timeout=90)
            js = r.json()
            if r.status_code == 200 and not js.get("error"): break
            time.sleep(5*(attempt+1))
        else:
            raise SystemExit(f"fail {y} {name}: {js}")
        h = js["hourly"]; df = pd.DataFrame({f"{name}_{k}": v for k,v in h.items() if k!="time"}, index=h["time"])
        frames.append(df); time.sleep(0.3)
    pd.concat(frames, axis=1).to_csv(f"{out}/weather_{y}.csv.gz", index_label="time")
    print("done", y, flush=True)
