"""Backlog D14: leveranciersopslagen per week bewaren als historie, per leverancier.

Elke wekelijkse run (workflow suppliers.yml) schrijft een snapshot naar model/data/suppliers/<datum>.json,
ook als er niets veranderde. Dit script bouwt daaruit app/api/_lib/supplier-history.json: per leverancier
alleen de momenten waarop opslag of vaste kosten veranderden ("geldig vanaf"). De server rekent daarmee
een laadsessie van maart met de opslag van maart, niet met die van nu (laadpaal D16, later 51, 54 en V3).

Draaien: cd model && PYTHONPATH=src python -m wattmodel.supplier_history
"""
from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SNAPDIR = ROOT / "model" / "data" / "suppliers"
OUT = ROOT / "app" / "api" / "_lib" / "supplier-history.json"


def build(snapshots: list[dict]) -> dict:
    """snapshots: [{"date": "YYYY-MM-DD", "suppliers": {key: {"markup": .., "fixed": ..}}}], in willekeurige volgorde."""
    hist: dict[str, list[dict]] = {}
    for snap in sorted(snapshots, key=lambda s: s["date"]):
        for key, row in snap["suppliers"].items():
            if row.get("markup") is None:
                continue
            entry = {"from": snap["date"], "markup": round(float(row["markup"]), 4), "fixed": row.get("fixed")}
            rows = hist.setdefault(key, [])
            if rows and rows[-1]["markup"] == entry["markup"] and rows[-1]["fixed"] == entry["fixed"]:
                continue  # niets veranderd: geen nieuwe regel
            rows.append(entry)
    dates = sorted(s["date"] for s in snapshots)
    return {"_meta": {"first": dates[0] if dates else None, "last": dates[-1] if dates else None, "snapshots": len(dates),
                      "unit": "markup EUR/kWh ex btw, fixed EUR/maand", "source": "model/data/suppliers/*.json"},
            "suppliers": hist}


def load_snapshots(d: Path = SNAPDIR) -> list[dict]:
    return [json.loads(p.read_text()) for p in sorted(d.glob("*.json"))]


def write_snapshot(date: str, suppliers: dict[str, dict], source: str, d: Path = SNAPDIR) -> Path:
    d.mkdir(parents=True, exist_ok=True)
    p = d / f"{date}.json"
    rows = {k: {"name": v.get("name"), "markup": v.get("markup"), "fixed": v.get("fixed")} for k, v in sorted(suppliers.items())}
    p.write_text(json.dumps({"date": date, "source": source, "suppliers": rows}, indent=1, ensure_ascii=False) + "\n")
    return p


def main() -> int:
    out = build(load_snapshots())
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"{out['_meta']['snapshots']} snapshots, {len(out['suppliers'])} leveranciers -> {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
