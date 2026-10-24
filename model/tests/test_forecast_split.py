"""D18: de splitsing in een openbaar en een intern bestand.

De harde eis: de meting tegenover WattWanneer en de uitleg van de gezondheidscontroles mogen niet
in het openbare bestand staan. Hun voorwaarden verbieden doorlevering, en wij publiceerden hun
cijfers in een bestand dat iedereen kon ophalen.
"""
import json

from wattmodel.forecast import live_summary, public_health, split_result

TRACK = {
    "generated_at": "2026-10-24T06:38:00+02:00",
    "ours": {"days": 7, "n_hours": 168, "by_horizon": {}, "headline": {"mae": 0.03, "n_hours": 168}},
    "wattwanneer_self_reported": {"mae": 0.02, "generated_at": "2026-10-24T05:00:00+02:00"},
    "wattwanneer_scored_by_us": {"days": 7, "n_hours": 168, "by_horizon": {}, "headline": {"mae": 0.04}},
    "verdict_apples_to_apples": "beter_of_gelijk",
    "periods": {"30_schoon": {
        "ours": {"days": 30, "n_hours": 672, "by_horizon": {}, "headline": {"mae": 0.0248, "bullseye_1h": 0.82, "within5": 0.87, "n_hours": 672}},
        "ww": {"days": 30, "n_hours": 672, "by_horizon": {}, "headline": {"mae": 0.031}},
    }},
}
HEALTH = {
    "ok": True,
    "generated_at": "2026-10-24T06:38:14+02:00",
    "anchor_day": "2026-10-24",
    "tomorrow_published": False,
    "duration_s": 435,
    "forecast_hours": 192,
    "price_source": "energy-charts",
    "price_license": "CC BY 4.0",
    "checks": {
        "prices_epex": {"ok": True, "info": "laatste uur 2026-10-24T23:00:00+02:00"},
        "track": {"ok": True, "info": "672 live uren gescoord"},
        "entsoe": {"ok": False, "error": "geen token"},
    },
}
RESULT = {
    "meta": {"generated_at": HEALTH["generated_at"], "anchor_day": "2026-10-24", "holdout_mae": {"1": 0.02}},
    "hours": [{"time": "2026-10-24T00:00:00+02:00", "price": 0.1, "source": "epex", "horizon": 0}],
    "quarters": [], "windows": {}, "days": [], "top_cheap": [], "top_expensive": [],
    "week_mean": 0.12, "week_summary": {"lines": ["a"]},
    "accuracy": {"window": "2026-01..2026-09", "days": 200, "method": "backtest", "by_horizon": {"1": {"mae": 0.021}}},
    "health": HEALTH,
}


def test_openbaar_bevat_geen_wattwanneer():
    public, _ = split_result(dict(RESULT), TRACK)
    blob = json.dumps(public).lower()
    assert "wattwanneer" not in blob
    assert "track" not in public


def test_openbaar_bevat_geen_controledetails():
    public, _ = split_result(dict(RESULT), TRACK)
    assert "checks" not in public["health"]
    assert json.dumps(public["health"]) .find("geen token") == -1
    # wat de app wel nodig heeft blijft erin
    assert public["health"]["ok"] is True
    assert public["health"]["anchor_day"] == "2026-10-24"
    assert public["health"]["price_source"] == "energy-charts"


def test_openbaar_houdt_alles_wat_de_schermen_nodig_hebben():
    public, _ = split_result(dict(RESULT), TRACK)
    for key in ("meta", "hours", "quarters", "windows", "days", "top_cheap", "top_expensive", "week_mean", "week_summary", "accuracy"):
        assert key in public, key


def test_failed_noemt_alleen_de_namen():
    h = public_health(HEALTH)
    assert h["failed"] == ["entsoe"]
    assert "checks" not in h


def test_intern_bevat_de_meting_en_de_controles():
    _, intern = split_result(dict(RESULT), TRACK)
    assert intern["track"] == TRACK
    assert intern["health"]["checks"]["entsoe"]["error"] == "geen token"
    assert intern["meta"]["anchor_day"] == "2026-10-24"


def test_intern_zonder_track_blijft_leesbaar():
    _, intern = split_result(dict(RESULT), None)
    assert intern["track"] is None
    assert intern["health"]["ok"] is True


def test_live_samenvatting_is_alleen_van_onszelf():
    live = live_summary(TRACK)
    assert live["mae"] == 0.0248
    assert live["days"] == 30
    assert live["period"] == "30_schoon"
    # 0,031 is het cijfer van WattWanneer en hoort hier niet in
    assert 0.031 not in live.values()


def test_live_samenvatting_valt_terug_op_ours():
    zonder_periods = {k: v for k, v in TRACK.items() if k != "periods"}
    live = live_summary(zonder_periods)
    assert live["mae"] == 0.03
    assert live["days"] == 7


def test_live_samenvatting_zonder_track():
    assert live_summary(None) is None
    assert live_summary({}) is None
