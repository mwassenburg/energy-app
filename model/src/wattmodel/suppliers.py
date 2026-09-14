"""Weekly supplier-tariff refresh: scrape overstappen.nl, update app/src/suppliers.json.

Exit code 0 = no change, 3 = file updated (the workflow then opens a pull request), 1 = parse failure.
Markups on overstappen are incl. VAT; we store ex VAT (divide by 1.21), 4 decimals.
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
from pathlib import Path

import requests

URL = "https://www.overstappen.nl/energie/leveranciers/dynamisch/"
PATH = Path(__file__).resolve().parents[3] / "app" / "src" / "suppliers.json"
ROW = re.compile(r"([A-Za-z][A-Za-z0-9 .&'-]{2,40}?)\s+€\s*(\d+,\d{2})\s+€\s*(\d,\d{3,5})\s+€\s*\d+,\d{2}\s+€\s*\d,\d{3,5}")


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.lower())


def scrape() -> dict[str, dict]:
    html = requests.get(URL, timeout=60, headers={"User-Agent": "Mozilla/5.0 (wattnu-suppliers)"}).text
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html))
    out = {}
    for m in ROW.finditer(text):
        # the row text starts right after the previous row's payment term; strip that prefix
        name = re.sub(r"^.*?(voorschot|betalen|Betaalwijze|&#8211;|–)\s+", "", m.group(1)).strip()
        fixed = float(m.group(2).replace(",", "."))
        markup_incl = float(m.group(3).replace(",", "."))
        if 0 < markup_incl < 0.1 and 0 < fixed < 20:
            out[slug(name)] = {"name": name, "fixed": fixed, "markup": round(markup_incl / 1.21, 4)}
    if len(out) < 10:
        raise RuntimeError(f"parse failure: only {len(out)} rows found")
    return out


def main() -> int:
    doc = json.loads(PATH.read_text())
    sup = doc["suppliers"]
    by_slug = {slug(v["name"]): k for k, v in sup.items()}
    scraped = scrape()
    changes = []
    for sl, row in scraped.items():
        key = by_slug.get(sl)
        if key is None:
            key = sl
            sup[key] = {"name": row["name"], "markup": row["markup"], "fixed": row["fixed"]}
            changes.append(f"nieuw: {row['name']} {row['markup']} ex btw, vast {row['fixed']}")
            continue
        cur = sup[key]
        if abs(cur.get("markup", 0) - row["markup"]) >= 0.0005 or abs(cur.get("fixed", 0) - row["fixed"]) >= 0.01:
            changes.append(f"{cur['name']}: opslag {cur.get('markup')} -> {row['markup']}, vast {cur.get('fixed')} -> {row['fixed']}")
            cur["markup"], cur["fixed"] = row["markup"], row["fixed"]
    if not changes:
        print("geen wijzigingen")
        return 0
    doc["_meta"]["updated"] = dt.date.today().isoformat()
    PATH.write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n")
    print("\n".join(changes))
    Path("/tmp/supplier_changes.md").write_text("\n".join(f"- {c}" for c in changes))
    return 3


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001
        print(f"FOUT: {e}")
        sys.exit(1)
