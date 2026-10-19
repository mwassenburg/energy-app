"""Playwright-controle voor backlog 50, 57, rest van 49, 24, 23 en 36 op 390 px breed, in Eenvoudig en Uitgebreid.
Draaien: npx expo export --platform web && (npx tsx tests/serve.ts 4173 &) && python3 tests/screenshots-50-57-49-24-23-36.py
De testserver rekent de terugblik (57) met een nagemaakt jaar uit forecast.json; Open-Meteo wordt nagebootst.
"""
import json, math, os, time, datetime
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:4173")
OUT = os.environ.get("OUT", os.path.join(os.path.dirname(__file__), "shots-batch2"))
os.makedirs(OUT, exist_ok=True)

PROFILE = dict(supplier="generic", batteryKwh=60, kwhPer100km=18, chargeKw=11, connectionKw=17.3, phases=3, amps=25,
               sohPct=100, marginPct=10, householdKw=1, hasSolar=True, quarterPlanning=False, solarMode="planes",
               solarPlanes=[dict(panels=5, wpPerPanel=390, azimuth=190, tilt=10), dict(panels=14, wpPerPanel=390, azimuth=292, tilt=60)],
               solarMaxKw=5.5, solarLat=52.31, solarLon=5.04, solarPlace="Weesp", kmPerYear=12000)
ROUTINE_OFF = dict(enabled=False, days=[True]*5+[False]*2, hour=7, mode="target", socTarget=80, socAssumed=40)

def settings(view, **kw):
    s = dict(onboarded=True, level="plannen", hasEV=True, priceBasis="allin", view=view, profile=PROFILE, routine=ROUTINE_OFF)
    s.update(kw)
    return s

def fake_open_meteo(route):
    start = datetime.date.today()
    times, gti = [], []
    for d in range(9):
        for h in range(24):
            times.append(f"{(start + datetime.timedelta(days=d)).isoformat()}T{h:02d}:00")
            gti.append(max(0.0, 500 * math.cos((h - 14) / 5 * math.pi / 2)) if 9 <= h <= 19 else 0.0)
    route.fulfill(status=200, content_type="application/json", body=json.dumps({"hourly": {"time": times, "global_tilted_irradiance": gti}}))

def open_app(ctx, s=None, ledger=None, tab="week"):
    page = ctx.new_page()
    page.route("**/api.open-meteo.com/**", fake_open_meteo)
    page.goto(BASE + "/")
    page.evaluate("([s, l]) => { localStorage.clear(); if (s) localStorage.setItem('wattnu.settings', JSON.stringify(s)); localStorage.setItem('wattnu.ledger', JSON.stringify(l)); }", [s, ledger or []])
    page.goto(BASE + (f"/?tab={tab}" if tab else "/"))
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

H = 3600 * 1000
now_ms = int(time.time() * 1000)

with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="nl-NL", timezone_id="Europe/Amsterdam")

    # 50: onboarding opnieuw doorlopen vanuit Meer, dan "Eerst rondkijken": moet op Week landen (de bug van Joris)
    page = open_app(ctx, settings("eenvoudig"), tab="more")
    page.click("[data-testid=fold-weergave]")
    page.click("text=Onboarding opnieuw doorlopen")
    page.wait_for_selector("[data-testid=onboarding-skip]")
    page.click("[data-testid=onboarding-skip]")
    time.sleep(0.6)
    check("50: Eerst rondkijken vanuit Meer landt op Week", page.locator("text=Deze week").count() >= 1 and page.locator("text=Mijn instellingen").count() == 0)
    shot(page, "01-rondkijken-landt-op-week")
    page.close()

    # 50 en 57: volledige onboarding met kilometers en "waar laad je thuis"
    page = open_app(ctx, None, tab=None)
    page.wait_for_selector("text=Maak het persoonlijk", timeout=15000)
    page.click("text=Maak het persoonlijk")
    page.click("[data-testid=onboarding-next]")
    page.wait_for_selector("text=Heb je een elektrische auto?")
    page.click("text=Gemiddelde EV (60 kWh)")
    page.click("text=Gewoon stopcontact")
    page.click("text=16.000 km")
    check("50: geen 'Snel, 11 kW'-vraag meer", "Hoe snel laadt de auto thuis?" not in page.inner_text("body"))
    shot(page, "02-onboarding-auto")
    page.click("[data-testid=onboarding-next]")
    page.wait_for_selector("[data-testid=terugblik-bedrag]", timeout=20000)
    body = page.inner_text("body")
    check("57: terugblik in de onboarding", "per jaar" in page.locator("[data-testid=terugblik-bedrag]").inner_text() and "16.000 km" in body)
    check("50: niveaus in gewone taal", "Ik kom thuis en wil zien" in body and "Ik laad op vaste dagen" in body and "Meer › Routine" in body)
    shot(page, "03-onboarding-niveaus-en-terugblik")
    page.click("[data-testid=onboarding-next]")
    time.sleep(0.6)
    s = page.evaluate("() => JSON.parse(localStorage.getItem('wattnu.settings'))")
    check("50: stopcontact = 2,3 kW en km bewaard", s["profile"]["chargeKw"] == 2.3 and s["profile"]["kmPerYear"] == 16000 and s["onboarded"])
    check("50: na Klaar op Week", page.locator("text=Deze week").count() >= 1)
    page.close()

    for view in ["eenvoudig", "uitgebreid"]:
        # 24 en 23 op Week
        future = dict(id="fut001", createdAt="2026-10-15T20:00:00Z", deadlineMs=now_ms + 30 * H, needKwh=24, supplier="generic",
                      plannedCost=4.2, naiveCost=5.4, plannedSaving=1.2, containsForecast=False,
                      windows=[dict(startMs=now_ms + 20 * H, endMs=now_ms + 22 * H, kwh=22, forecast=False)],
                      status="planned", realisedSaving=None, auto=False, need=dict(mode="target", socNow=30, socTarget=80, km=0, kwh=0))
        page = open_app(ctx, settings(view), ledger=[future], tab="week")
        page.wait_for_selector("[data-testid=forecast-info]", timeout=15000)
        fi = page.locator("[data-testid=forecast-info]").inner_text()
        check(f"{view}: 24 blok Prijsvoorspelling", all(t in fi for t in ["Zeker", "Verwacht", "Volgende update", "Goedkoopste dag"]))
        page.locator("[data-testid=forecast-info]").scroll_into_view_if_needed()
        shot(page, f"04-{view}-prijsvoorspelling")
        page.get_by_role("radio", name="Vandaag").first.click()
        time.sleep(0.4)
        tl = page.locator("[data-testid=two-lines]").first.inner_text()
        check(f"{view}: 23 twee regels op Week-dag", "Nu (" in tl and "Dal:" in tl)
        # rest 49: Plan aanpassen op Week laadt het plan
        page.locator("[data-testid=week-edit]").scroll_into_view_if_needed()
        page.click("[data-testid=week-edit]")
        page.wait_for_selector("[data-testid=editing]", timeout=10000)
        check(f"{view}: 49 Plan aanpassen op Week vult het formulier", "Je wijzigt het plan" in page.inner_text("body"))
        shot(page, f"05-{view}-plan-aanpassen-vanaf-week")
        page.close()

        # 23 op Vandaag
        page = open_app(ctx, settings(view), tab="today")
        page.wait_for_selector("[data-testid=two-lines]", timeout=15000)
        page.locator("[data-testid=two-lines]").scroll_into_view_if_needed()
        check(f"{view}: 23 twee regels op Vandaag", "Nu (" in page.locator("[data-testid=two-lines]").inner_text())
        shot(page, f"06-{view}-vandaag-twee-regels")
        page.close()

        # 57 en 36 op Laadplan: deadline vandaag 20:00 zodat het plan in daguren valt
        page = open_app(ctx, settings(view), tab="plan")
        page.wait_for_selector("text=Wanneer moet de auto klaar zijn?", timeout=15000)
        page.locator("[data-testid=saving]").or_(page.get_by_text("Even goedkoop")).first.wait_for(timeout=15000)
        time.sleep(0.6)
        if view == "uitgebreid":
            check("uitgebreid: 36 zonaandeel in het laadplan", page.locator("[data-testid=solar-share]").count() == 1)
            page.locator("[data-testid=solar-share]").scroll_into_view_if_needed()
            shot(page, "07-uitgebreid-laadplan-zon")
        else:
            check("eenvoudig: 36 zonaandeel verborgen", page.locator("[data-testid=solar-share]").count() == 0)
        page.wait_for_selector("[data-testid=terugblik-bedrag]", timeout=20000)
        page.locator("[data-testid=terugblik]").scroll_into_view_if_needed()
        check(f"{view}: 57 terugblik op Laadplan", "per jaar" in page.locator("[data-testid=terugblik-bedrag]").inner_text())
        shot(page, f"08-{view}-terugblik")
        page.close()

    browser.close()

fails = [c for c in checks if not c[1]]
print(f"\n{len(checks) - len(fails)} van {len(checks)} controles goed")
if fails:
    for f in fails: print("FAIL:", f[0])
    raise SystemExit(1)
