"""Playwright-controle voor backlog 52, 55, 56, 26, 49 en 6 op 390 px breed, in Eenvoudig en Uitgebreid.
Draaien: npx expo export --platform web && (npx tsx tests/serve.ts 4173 &) && python3 tests/screenshots-52-55-56-26-49-6.py
De zonverwachting (Open-Meteo) wordt in de test nagebootst, omdat de testomgeving geen internet heeft.
"""
import json, math, os, time, datetime
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:4173")
OUT = os.environ.get("OUT", os.path.join(os.path.dirname(__file__), "shots-batch"))
os.makedirs(OUT, exist_ok=True)

PROFILE = dict(supplier="generic", batteryKwh=60, kwhPer100km=18, chargeKw=11, connectionKw=17.3, phases=3, amps=25,
               sohPct=100, marginPct=10, householdKw=1, hasSolar=True, quarterPlanning=False, solarMode="planes",
               solarPlanes=[dict(panels=5, wpPerPanel=390, azimuth=190, tilt=10), dict(panels=14, wpPerPanel=390, azimuth=292, tilt=60)],
               solarMaxKw=5.5, solarLat=52.31, solarLon=5.04, solarPlace="Weesp")
PHEV_1FASE = dict(PROFILE, hasSolar=False, plate="XX123X", make="Toyota", model="RAV4 Plug-in", batteryKwh=12, kwhPer100km=20,
                  chargeKw=11, phases=1, amps=25, connectionKw=5.8)
ROUTINE_ON = dict(enabled=True, days=[True]*5+[False]*2, hour=7, mode="target", socTarget=80, socAssumed=40)
ROUTINE_OFF = dict(ROUTINE_ON, enabled=False)

def settings(view, profile=PROFILE, **kw):
    s = dict(onboarded=True, level="plannen", hasEV=True, priceBasis="allin", view=view, profile=profile, routine=ROUTINE_OFF)
    s.update(kw)
    return s

def fake_open_meteo(route):
    # 9 dagen uurlijkse instraling: een klok rond 14 uur, sterker op dagen 2 en 3.
    start = datetime.date.today()
    times, gti = [], []
    for d in range(9):
        for h in range(24):
            times.append(f"{(start + datetime.timedelta(days=d)).isoformat()}T{h:02d}:00")
            peak = 600 if d in (1, 2) else 300
            gti.append(max(0.0, peak * math.cos((h - 14) / 5 * math.pi / 2)) if 9 <= h <= 19 else 0.0)
    route.fulfill(status=200, content_type="application/json", body=json.dumps({"hourly": {"time": times, "global_tilted_irradiance": gti}}))

def open_app(ctx, s, ledger=None, tab="week"):
    page = ctx.new_page()
    page.route("**/api.open-meteo.com/**", fake_open_meteo)
    page.goto(BASE + "/")
    page.evaluate("([s, l]) => { localStorage.clear(); localStorage.setItem('wattnu.settings', JSON.stringify(s)); localStorage.setItem('wattnu.ledger', JSON.stringify(l)); }", [s, ledger or []])
    page.goto(BASE + f"/?tab={tab}")
    page.wait_for_load_state("networkidle")
    time.sleep(0.8)
    return page

def shot(page, name):
    path = os.path.join(OUT, name + ".png")
    page.screenshot(path=path, full_page=True)
    print("shot", path)

checks = []
def check(label, cond):
    checks.append((label, bool(cond)))
    print(("OK  " if cond else "FAIL"), label)

now_ms = int(time.time() * 1000)
H = 3600 * 1000
def entry(id, deadline, status="planned", start=None, auto=False, saving=1.2, realised=None):
    start = start if start is not None else deadline - 6 * H
    return dict(id=id, createdAt="2026-10-15T20:00:00Z", deadlineMs=deadline, needKwh=24, supplier="generic",
                plannedCost=4.2, naiveCost=4.2 + saving, plannedSaving=saving, containsForecast=False,
                windows=[dict(startMs=start, endMs=start + 2 * H, kwh=22, forecast=False)],
                status=status, realisedSaving=realised, auto=auto, need=dict(mode="target", socNow=40, socTarget=80, km=0, kwh=0))

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="nl-NL", timezone_id="Europe/Amsterdam")

    for view in ["eenvoudig", "uitgebreid"]:
        # 55: openingskaart op Morgen
        page = open_app(ctx, settings(view), tab="tomorrow")
        page.wait_for_selector("[data-testid=verdict-tomorrow]", timeout=15000)
        txt = page.locator("[data-testid=verdict-tomorrow]").inner_text()
        check(f"{view}: openingskaart op Morgen", "Morgen" in txt and "Goedkoopste moment morgen" in txt)
        shot(page, f"01-{view}-morgen-openingskaart")
        page.close()

        # 56: zonnekaart in kWh en in euro's
        page = open_app(ctx, settings(view), tab="week")
        page.wait_for_selector("text=Je zonnepanelen deze week", timeout=15000)
        card = page.locator("text=Je zonnepanelen deze week").locator("xpath=ancestor::div[3]")
        kwh_txt = page.locator("[data-testid=solar-week-total]").inner_text()
        page.locator("[data-testid=solar-week-total]").scroll_into_view_if_needed()
        shot(page, f"02-{view}-zon-kwh")
        page.get_by_role("radio", name="€").click()
        time.sleep(0.3)
        eur_txt = page.locator("[data-testid=solar-week-total]").inner_text()
        check(f"{view}: zonnekaart wisselt naar euro's", "kWh" in kwh_txt and "€" in eur_txt and "waard" in eur_txt)
        shot(page, f"03-{view}-zon-euro")
        page.close()

        # 6 en 55: Meer in uitklapblokken; records en trefzekerheid alleen in Uitgebreid; 26 prijsopbouw
        page = open_app(ctx, settings(view, push=True), tab="more")
        body = page.inner_text("body")
        for t in ["Weergave en gebruik", "Mijn leverancier", "Mijn auto", "Zonnepanelen", "Meldingen", "Routine"]:
            check(f"{view}: blok {t} in Meer", t in body)
        check(f"{view}: blokken staan dicht (geen leverancierkeuze zichtbaar)", "Opslag " not in body)
        has_records = "Goedkoopste uur ooit" in body and "Hoe goed is de voorspelling?" in body
        check(f"{view}: records en trefzekerheid {'verborgen' if view == 'eenvoudig' else 'zichtbaar'}", (not has_records) if view == "eenvoudig" else has_records)
        check(f"{view}: prijsopbouw met btw", page.locator("[data-testid=price-buildup]").count() == 1 and "Btw" in page.locator("[data-testid=price-buildup]").inner_text())
        if view == "uitgebreid":
            t = page.inner_text("body")
            check("uitgebreid: trefzekerheid begint met het blok", "Het goedkoopste blok van 3 uur van morgen ligt in" in t and "van de gemiddelde prijs per kWh" in t)
        shot(page, f"04-{view}-meer-dicht")
        page.click("[data-testid=fold-meldingen]")
        page.wait_for_selector("text=Seintje als je laadplan begint")
        check(f"{view}: keuze 15 min, 30 min, 1 uur", all(page.get_by_role("radio", name=n).count() == 1 for n in ["15 min", "30 min", "1 uur"]))
        page.click("[data-testid=fold-zon]")
        page.wait_for_selector("text=Per dakvlak (nauwkeurig)")
        shot(page, f"05-{view}-meer-meldingen-en-zon-open")
        page.click("[data-testid=fold-routine]")
        page.get_by_role("radio", name="Aan").last.click()
        time.sleep(0.3)
        s = page.evaluate("() => JSON.parse(localStorage.getItem('wattnu.settings'))")
        check(f"{view}: routine aan via Meer zet niveau Vanzelf en geldt als bevestigd", s["routine"]["enabled"] and s["level"] == "vanzelf" and s.get("routineChecked") is True)
        page.close()

        # 55 (bij 34): bestaande routine die nooit bevestigd is
        page = open_app(ctx, settings(view, level="vanzelf", routine=ROUTINE_ON), tab="week")
        page.wait_for_selector("[data-testid=routine-check]", timeout=15000)
        shot(page, f"06-{view}-routine-controleren")
        page.click("[data-testid=routine-off]")
        time.sleep(0.3)
        s = page.evaluate("() => JSON.parse(localStorage.getItem('wattnu.settings'))")
        check(f"{view}: routine uitzetten via de vraag", not s["routine"]["enabled"] and s.get("routineChecked") is True and page.locator("[data-testid=routine-check]").count() == 0)
        page.close()

        # 49: lijst met plannen; openen, wijzigen, verwijderen; overgeslagen ingeklapt
        ledger = [
            entry("fut001", now_ms + 30 * H, start=now_ms + 20 * H),
            entry("chg001", now_ms - 50 * H, status="charged", realised=1.5),
            entry("skp001", now_ms - 74 * H, status="skipped", auto=True, realised=0),
            entry("skp002", now_ms - 98 * H, status="skipped", auto=True, realised=0),
            entry("skp003", now_ms - 122 * H, status="skipped", auto=True, realised=0),
        ]
        page = open_app(ctx, settings(view, push=True), ledger=ledger, tab="plan")
        page.wait_for_selector("text=Mijn besparingen", timeout=15000)
        check(f"{view}: overgeslagen ingeklapt", "Overgeslagen (3)" in page.inner_text("body") and page.locator("[data-testid=plan-row-skp001]").count() == 0)
        page.click("[data-testid=plan-row-fut001]")
        page.wait_for_selector("[data-testid=plan-detail-fut001]")
        page.locator("[data-testid=plan-detail-fut001]").scroll_into_view_if_needed()
        shot(page, f"07-{view}-plan-open")
        page.click("[data-testid=plan-edit-fut001]")
        page.wait_for_selector("[data-testid=editing]")
        page.locator("[data-testid=use-plan]").or_(page.get_by_text("Even goedkoop")).first.wait_for(timeout=15000)
        time.sleep(0.8)
        shot(page, f"08-{view}-plan-wijzigen")
        check(f"{view}: knop heet Wijziging opslaan", "Wijziging opslaan" in page.inner_text("body"))
        page.click("[data-testid=use-plan]")
        page.wait_for_selector("text=staat in je lijst")
        led = page.evaluate("() => JSON.parse(localStorage.getItem('wattnu.ledger'))")
        check(f"{view}: gewijzigd plan vervangt het oude", not any(e["id"] == "fut001" for e in led) and len([e for e in led if e["status"] == "planned"]) == 1)
        check(f"{view}: seintje genoemd na opslaan", "seintje" in page.inner_text("body"))
        page.locator("text=staat in je lijst").scroll_into_view_if_needed()
        shot(page, f"09-{view}-plan-opgeslagen-seintje")
        page.click("[data-testid=plan-row-chg001]")
        page.click("[data-testid=plan-delete-chg001]")
        page.click("[data-testid=plan-delete-yes-chg001]")
        time.sleep(0.3)
        led = page.evaluate("() => JSON.parse(localStorage.getItem('wattnu.ledger'))")
        check(f"{view}: plan verwijderd", not any(e["id"] == "chg001" for e in led))
        page.click("[data-testid=skipped-toggle]")
        time.sleep(0.2)
        page.locator("[data-testid=skipped-toggle]").scroll_into_view_if_needed()
        shot(page, f"10-{view}-overgeslagen-open")
        page.close()

        # 55 (bij 11 en 3): niet meer km dan de accu kan; aansluiting in gewone taal
        page = open_app(ctx, settings(view, profile=PHEV_1FASE), tab="plan")
        page.wait_for_selector("text=Wanneer moet de auto klaar zijn?", timeout=15000)
        page.click("text=Kilometers")
        page.fill("[data-testid=km-input]", "500")
        time.sleep(0.8)
        val = page.input_value("[data-testid=km-input]")
        check(f"{view}: km begrensd op een volle accu ({val})", val.isdigit() and int(val) <= 60)
        page.locator("[data-testid=saving]").or_(page.get_by_text("Even goedkoop")).first.wait_for(timeout=15000)
        time.sleep(0.6)
        body = page.inner_text("body")
        check(f"{view}: aansluitingtekst in gewone taal", "kan alleen op 3 fasen" in body and "1-fase" not in body)
        shot(page, f"11-{view}-phev-km-en-aansluiting")
        page.close()

    browser.close()

fails = [c for c in checks if not c[1]]
print(f"\n{len(checks) - len(fails)} van {len(checks)} controles goed")
if fails:
    for f in fails: print("FAIL:", f[0])
    raise SystemExit(1)
