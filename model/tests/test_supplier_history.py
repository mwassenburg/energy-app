"""Backlog D14: historie van leveranciersopslagen."""
from wattmodel.supplier_history import build, write_snapshot, load_snapshots


def test_only_changes_are_kept(tmp_path):
    write_snapshot("2026-09-14", {"tibber": {"name": "Tibber", "markup": 0.0205, "fixed": 5.99}}, "test", tmp_path)
    write_snapshot("2026-09-21", {"tibber": {"name": "Tibber", "markup": 0.0205, "fixed": 5.99}}, "test", tmp_path)
    write_snapshot("2026-10-15", {"tibber": {"name": "Tibber", "markup": 0.0149, "fixed": 5.99}, "nieuw": {"name": "Nieuw", "markup": 0.01, "fixed": 4.0}}, "test", tmp_path)
    out = build(load_snapshots(tmp_path))
    assert out["suppliers"]["tibber"] == [{"from": "2026-09-14", "markup": 0.0205, "fixed": 5.99}, {"from": "2026-10-15", "markup": 0.0149, "fixed": 5.99}]
    assert out["suppliers"]["nieuw"][0]["from"] == "2026-10-15"
    assert out["_meta"]["snapshots"] == 3 and out["_meta"]["first"] == "2026-09-14"


def test_order_independent(tmp_path):
    snaps = [{"date": "2026-10-15", "suppliers": {"a": {"markup": 0.02, "fixed": 1}}}, {"date": "2026-09-14", "suppliers": {"a": {"markup": 0.01, "fixed": 1}}}]
    assert [r["from"] for r in build(snaps)["suppliers"]["a"]] == ["2026-09-14", "2026-10-15"]
