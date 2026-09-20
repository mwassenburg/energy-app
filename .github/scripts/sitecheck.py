"""Beoordeelt wat wattnu.vercel.app op dit moment serveert en schrijft sitecheck.json.

Wordt aangeroepen door .github/workflows/sitecheck.yml met drie argumenten: de HTTP-status van
forecast.json, die van de homepage, en de laatste Forecast-commit op main ("<iso> <bericht>").
De bewaker leest het resultaat van de tak sitecheck; zie docs/routine-bewaker.md.
"""

import json
import sys
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

NL = ZoneInfo("Europe/Amsterdam")
MAX_AGE_HOURS = 9  # zelfde grens als de bewaker: de middag- of avondrun moet erin zitten
DEPLOY_LAG_MINUTES = 20  # commit ouder dan dit en nog niet live: de deploy hangt

HEADERS = ("age", "x-vercel-cache", "last-modified", "x-vercel-id")


def read_headers(path="headers.txt"):
    out = {}
    try:
        for line in open(path, encoding="utf-8", errors="replace"):
            name, _, value = line.partition(":")
            if name.strip().lower() in HEADERS:
                out[name.strip().lower()] = value.strip()
    except FileNotFoundError:
        pass
    return out


def main():
    code, home, commit = sys.argv[1], sys.argv[2], (sys.argv[3] if len(sys.argv) > 3 else "")
    now = datetime.now(timezone.utc)
    commit_iso, _, commit_msg = commit.partition(" ")
    res = {
        "checked_at": now.isoformat(timespec="seconds"),
        "forecast_http": code,
        "homepage_http": home,
        "headers": read_headers(),
        "last_forecast_commit": {"committed_at": commit_iso or None, "message": commit_msg or None},
    }

    if code != "200":
        res["verdict"] = "onbereikbaar"
        res["detail"] = f"forecast.json gaf HTTP {code}"
        return write(res)

    data = json.load(open("live.json", encoding="utf-8"))
    meta, health = data.get("meta", {}), data.get("health", {})
    generated_at = meta.get("generated_at")
    gen = datetime.fromisoformat(generated_at)
    age_h = (now - gen).total_seconds() / 3600
    tomorrow = (now.astimezone(NL) + timedelta(days=1)).date().isoformat()
    res.update({
        "generated_at": generated_at,
        "age_hours": round(age_h, 2),
        "anchor_day": meta.get("anchor_day"),
        "expected_anchor_day": tomorrow,
        "tomorrow_published": health.get("tomorrow_published"),
        "health_ok": health.get("ok"),
        "failing_checks": sorted(k for k, v in (health.get("checks") or {}).items() if not v.get("ok")),
        "hours": len(data.get("hours") or []),
        "homepage_has_wattnu": "WattNu" in open("home.html", encoding="utf-8", errors="replace").read(),
    })

    # Staat er een nieuwere Forecast-commit dan wat de site serveert, dan hangt de deploy of de cache.
    deploy_behind = False
    if commit_iso:
        try:
            deploy_behind = datetime.fromisoformat(commit_iso) - gen > timedelta(minutes=DEPLOY_LAG_MINUTES)
        except ValueError:
            pass
    res["deploy_behind_commit"] = deploy_behind

    if deploy_behind:
        res["verdict"] = "deploy_achter"
        res["detail"] = f"commit {commit_iso} is nieuwer dan de live generated_at {generated_at}"
    elif age_h > MAX_AGE_HOURS:
        res["verdict"] = "verouderd"
        res["detail"] = f"live forecast is {age_h:.1f} uur oud"
    elif res["anchor_day"] != tomorrow or not health.get("tomorrow_published"):
        res["verdict"] = "morgen_ontbreekt"
        res["detail"] = f"anchor_day {res['anchor_day']}, verwacht {tomorrow}"
    elif not res["homepage_has_wattnu"] or home != "200":
        res["verdict"] = "homepage_kapot"
        res["detail"] = f"homepage gaf HTTP {home}"
    else:
        res["verdict"] = "ok"
        res["detail"] = "live site is vers en bevat morgen"
    return write(res)


def write(res):
    json.dump(res, open("sitecheck.json", "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print(json.dumps(res, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
