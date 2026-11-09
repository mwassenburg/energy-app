"""Beoordeelt wat wattnu.vercel.app op dit moment serveert en schrijft sitecheck.json.

Wordt aangeroepen door .github/workflows/sitecheck.yml met de HTTP-status van /api/forecast (sinds
D18 de plek van de oude forecast.json), die van de homepage, de laatste Forecast-commit op main
("<iso> <bericht>") en, sinds D42, de status en de duur van /api/terugblik.
De bewaker leest het resultaat van de tak sitecheck; zie docs/routine-bewaker.md.
"""

import json
import sys
from datetime import datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

NL = ZoneInfo("Europe/Amsterdam")
MAX_AGE_HOURS = 9  # zelfde grens als de bewaker: de middag- of avondrun moet erin zitten
DEPLOY_LAG_MINUTES = 20  # commit ouder dan dit en nog niet live: de deploy hangt

# D42: /api/terugblik mag 60 seconden duren (maxDuration) en haalt bij een lege cache een jaar
# uurprijzen op. Blijft hij boven deze grens, dan werkt de prijscache niet en is een 504 een kwestie
# van tijd; op 9 november was dat precies het verloop. Een trage route is hier dus geen schoonheids-
# foutje maar een storing die zich nog niet heeft voorgedaan.
TERUGBLIK_SLOW_SECONDS = 25

# De day-ahead-prijzen voor morgen verschijnen rond 13:00 NL. Een forecast die daarna is gemaakt
# moet morgen bevatten; daarvoor is vandaag de laatste volle dag en dus de juiste anchor_day.
PUBLISHED_NL = time(14, 0)
# Uiterlijk om dit uur NL moet morgen live staan, ook als de middagrun uitblijft of te laat draait.
TOMORROW_DEADLINE_NL = time(17, 0)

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
    tb_code = sys.argv[4] if len(sys.argv) > 4 else ""
    try:
        tb_seconds = round(float(sys.argv[5]), 1) if len(sys.argv) > 5 else None
    except ValueError:
        tb_seconds = None
    now = datetime.now(timezone.utc)
    commit_iso, _, commit_msg = commit.partition(" ")
    res = {
        "checked_at": now.isoformat(timespec="seconds"),
        "forecast_http": code,
        "homepage_http": home,
        "headers": read_headers(),
        "last_forecast_commit": {"committed_at": commit_iso or None, "message": commit_msg or None},
    }
    if tb_code:
        res["terugblik"] = {"http": tb_code, "seconds": tb_seconds}

    if code != "200":
        res["verdict"] = "onbereikbaar"
        res["detail"] = f"/api/forecast gaf HTTP {code}"
        return write(res)

    data = json.load(open("live.json", encoding="utf-8"))
    meta, health = data.get("meta", {}), data.get("health", {})
    generated_at = meta.get("generated_at")
    gen = datetime.fromisoformat(generated_at)
    age_h = (now - gen).total_seconds() / 3600
    now_nl = now.astimezone(NL)
    today = now_nl.date()
    must_have_tomorrow = (
        gen >= datetime.combine(today, PUBLISHED_NL, NL) or now_nl.time() >= TOMORROW_DEADLINE_NL
    )
    expected = (today + timedelta(days=1) if must_have_tomorrow else today).isoformat()
    res.update({
        "generated_at": generated_at,
        "age_hours": round(age_h, 2),
        "anchor_day": meta.get("anchor_day"),
        "expected_anchor_day": expected,
        "must_have_tomorrow": must_have_tomorrow,
        "tomorrow_published": health.get("tomorrow_published"),
        "health_ok": health.get("ok"),
        # D18: de openbare samenvatting noemt alleen welke controles faalden, niet hun uitleg.
        "failing_checks": health.get("failed")
        or sorted(k for k, v in (health.get("checks") or {}).items() if not v.get("ok")),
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
    elif (res["anchor_day"] or "") < expected or (must_have_tomorrow and not health.get("tomorrow_published")):
        res["verdict"] = "morgen_ontbreekt"
        res["detail"] = f"anchor_day {res['anchor_day']}, verwacht {expected}"
    elif not res["homepage_has_wattnu"] or home != "200":
        res["verdict"] = "homepage_kapot"
        res["detail"] = f"homepage gaf HTTP {home}"
    elif tb_code and tb_code != "200":
        res["verdict"] = "route_kapot"
        res["detail"] = f"/api/terugblik gaf HTTP {tb_code} na {tb_seconds} s"
    elif tb_seconds is not None and tb_seconds > TERUGBLIK_SLOW_SECONDS:
        res["verdict"] = "route_traag"
        res["detail"] = (
            f"/api/terugblik deed er {tb_seconds} s over (grens {TERUGBLIK_SLOW_SECONDS} s). "
            "Waarschijnlijk werkt de prijscache niet, en dan is een time-out een kwestie van tijd."
        )
    else:
        res["verdict"] = "ok"
        res["detail"] = "live site is vers en bevat morgen"
    return write(res)


def write(res):
    json.dump(res, open("sitecheck.json", "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    print(json.dumps(res, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
