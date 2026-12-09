"""Tests voor .github/scripts/live_forecast.py (deploy bevestigen, incident 22 nov 2026).

Draait tegen een nagebootste wattnu.vercel.app op localhost: /api/token geeft een token, en
/api/forecast serveert per aanroep de volgende generated_at uit een lijst.
"""

import importlib.util
import json
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / ".github" / "scripts" / "live_forecast.py"


class FakeSite:
    def __init__(self, sequence, codes=None):
        self.sequence = list(sequence)  # generated_at per forecast-aanroep; de laatste blijft staan
        self.codes = list(codes or [])  # optioneel: HTTP-status per aanroep (bv. 401, 500)
        self.forecast_calls = 0
        self.token_calls = 0
        site = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _json(self, code, obj):
                body = json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                if self.path == "/api/token":
                    site.token_calls += 1
                    return self._json(200, {"token": f"tok{site.token_calls}"})
                return self._json(404, {})

            def do_GET(self):
                if not self.path.startswith("/api/forecast?t="):
                    return self._json(404, {})
                i = site.forecast_calls
                site.forecast_calls += 1
                code = site.codes[i] if i < len(site.codes) else 200
                if code != 200:
                    return self._json(code, {"error": "x"})
                if not self.headers.get("Authorization", "").startswith("Bearer tok"):
                    return self._json(401, {"error": "token"})
                gen = site.sequence[min(i, len(site.sequence) - 1)]
                return self._json(200, {"meta": {"generated_at": gen}, "hours": []})

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


@pytest.fixture
def lf(monkeypatch):
    def load(site):
        monkeypatch.setenv("WATTNU_BASE", site.base)
        spec = importlib.util.spec_from_file_location("live_forecast", SCRIPT)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    return load


OLD = "2026-11-22T06:40:00+00:00"
NEW = "2026-11-22T08:12:31+00:00"


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def sleep(self, s):
        self.t += s

    def now(self):
        return self.t


def test_is_live_compares_as_datetimes(lf):
    site = FakeSite([NEW])
    try:
        mod = lf(site)
        assert mod.is_live(NEW, NEW)
        assert mod.is_live("2026-11-22T09:12:31+01:00", NEW)  # zelfde moment, andere zone
        assert mod.is_live("2026-11-22T12:00:00+00:00", NEW)  # nieuwere run is ook goed
        assert not mod.is_live(OLD, NEW)
        assert not mod.is_live(None, NEW)
    finally:
        site.close()


def test_wait_succeeds_once_deploy_lands(lf):
    site = FakeSite([OLD, OLD, OLD, NEW])
    try:
        mod, clock = lf(site), FakeClock()
        assert mod.wait(NEW, timeout=600, interval=20, sleep=clock.sleep, clock=clock.now)
        assert site.forecast_calls == 4
        assert clock.t == 60
        assert site.token_calls == 1  # één token voor alle pogingen
    finally:
        site.close()


def test_wait_times_out_after_about_ten_minutes(lf):
    site = FakeSite([OLD])
    try:
        mod, clock = lf(site), FakeClock()
        assert not mod.wait(NEW, timeout=600, interval=20, sleep=clock.sleep, clock=clock.now)
        assert clock.t == 600
        assert site.forecast_calls == 31  # direct, en daarna elke 20 s tot en met 600 s
    finally:
        site.close()


def test_wait_survives_errors_and_refreshes_token_on_401(lf):
    site = FakeSite([NEW], codes=[500, 401])
    try:
        mod, clock = lf(site), FakeClock()
        assert mod.wait(NEW, timeout=600, interval=20, sleep=clock.sleep, clock=clock.now)
        assert site.token_calls == 2
    finally:
        site.close()


def test_cli_exit_codes(monkeypatch):
    site = FakeSite([OLD])
    try:
        env = {"WATTNU_BASE": site.base, "PATH": "/usr/bin:/bin"}
        run = lambda *a: subprocess.run([sys.executable, str(SCRIPT), *a], env=env, capture_output=True, text=True)
        r = run("get")
        assert r.returncode == 0 and r.stdout.strip() == OLD
        assert run("wait", "--expect", OLD, "--timeout", "1", "--interval", "1").returncode == 0
        assert run("wait", "--expect", NEW, "--timeout", "1", "--interval", "1").returncode == 2
        assert run("wait", "--expect", "null", "--timeout", "1").returncode == 1
    finally:
        site.close()
