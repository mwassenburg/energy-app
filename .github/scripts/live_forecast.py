"""Leest de live generated_at van wattnu.vercel.app en wacht tot een bepaalde versie live staat.

Gedeeld door .github/workflows/daily.yml (deploy bevestigen na de push) en sitecheck.yml (pas
oordelen als de deploy bij is). Haalt de voorspelling op dezelfde manier op als de Sitecheck: een
anoniem apparaattoken via POST /api/token, daarna GET /api/forecast met een cache-buster en
no-cache-headers.

  python3 live_forecast.py get
      drukt de live generated_at af (leeg bij een fout); exit 0 bij HTTP 200, anders 1.
  python3 live_forecast.py wait --expect <iso> [--timeout 600] [--interval 20]
      pollt tot de live generated_at minstens <iso> is. Exit 0 = live, 2 = time-out.

Achtergrond (incident 22 nov 2026): de Git-koppeling van Vercel miste forecast-commit 78bbb16
volledig, zonder mislukte deploy. Dat zie je alleen door naar de live versie te kijken.

WATTNU_BASE zet de basis-URL (voor tests met een nagebootste server).
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime

BASE = os.environ.get("WATTNU_BASE", "https://wattnu.vercel.app").rstrip("/")
TIMEOUT = 20  # seconden per verzoek


def _request(method, path, token=None):
    req = urllib.request.Request(BASE + path, method=method, data=b"" if method == "POST" else None)
    req.add_header("Cache-Control", "no-cache")
    req.add_header("Pragma", "no-cache")
    req.add_header("User-Agent", "wattnu-deploycheck")
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except (urllib.error.URLError, OSError) as e:
        print(f"  verzoek {path.split('?')[0]} mislukt: {e}", file=sys.stderr)
        return 0, b""


def get_token():
    code, body = _request("POST", "/api/token")
    if code != 200:
        return ""
    try:
        return json.loads(body).get("token") or ""
    except ValueError:
        return ""


def live_generated_at(token):
    """(http-status, generated_at of None). Status 401 betekent: nieuw token halen."""
    code, body = _request("GET", f"/api/forecast?t={int(time.time())}", token)
    if code != 200:
        return code, None
    try:
        return code, (json.loads(body).get("meta") or {}).get("generated_at")
    except ValueError:
        return code, None


def parse(iso):
    try:
        return datetime.fromisoformat(iso) if iso else None
    except ValueError:
        return None


def is_live(live, expected):
    """True als de live versie dezelfde of een nieuwere is dan de verwachte."""
    lv, ex = parse(live), parse(expected)
    if lv is None or ex is None:
        return live is not None and live == expected
    return lv >= ex


def wait(expected, timeout, interval, sleep=time.sleep, clock=time.monotonic):
    deadline = clock() + timeout
    token = get_token()
    poging = 0
    while True:
        poging += 1
        code, live = live_generated_at(token)
        if code == 401:  # token verlopen of de deploy wisselde net van sleutel
            token = get_token()
            code, live = live_generated_at(token)
        print(f"poging {poging}: HTTP {code}, live {live}, verwacht {expected}", flush=True)
        if code == 200 and is_live(live, expected):
            return True
        if clock() + interval > deadline:
            return False
        sleep(interval)


def main(argv=None):
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("get")
    w = sub.add_parser("wait")
    w.add_argument("--expect", required=True)
    w.add_argument("--timeout", type=float, default=600)
    w.add_argument("--interval", type=float, default=20)
    a = p.parse_args(argv)

    if a.cmd == "get":
        code, live = live_generated_at(get_token())
        print(live or "")
        return 0 if code == 200 else 1
    if parse(a.expect) is None:
        print(f"::error::ongeldige --expect: {a.expect!r}")
        return 1
    if wait(a.expect, a.timeout, a.interval):
        print(f"live: {a.expect} (of nieuwer)")
        return 0
    print(f"time-out na {a.timeout:.0f} s: {a.expect} staat niet live")
    return 2


if __name__ == "__main__":
    sys.exit(main())
