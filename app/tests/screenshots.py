"""Playwright-screenshots van het laadplan op 390 px breed (journey-werkwijze), in Eenvoudig en Uitgebreid,
voor een auto zonder kenteken en een plug-in hybride met kleine accu, plus de beloning na het laden (4).
Draaien: npx expo export --platform web && npx tsx tests/serve.ts 4173 &  python3 tests/screenshots.py
"""
import json, os, sys, time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:4173")
OUT = os.environ.get("OUT", os.path.join(os.path.dirname(__file__), "shots"))
os.makedirs(OUT, exist_ok=True)

DEFAULT_PROFILE = dict(supplier="generic", batteryKwh=60, kwhPer100km=18, chargeKw=11, connectionKw=17.3, phases=3, amps=25,
                       sohPct=100, marginPct=10, householdKw=1, hasSolar=False, quarterPlanning=False)
PHEV = dict(DEFAULT_PROFILE, plate="XX123X", make="Toyota", model="RAV4 Plug-in", year=2022, rangeKm=60,
            batteryKwh=12, kwhPer100km=20, chargeKw=3.7)

def settings(view, profile):
    return dict(onboarded=True, level="plannen", hasEV=True, priceBasis="allin", view=view, profile=profile,
                routine=dict(enabled=False, days=[True]*5+[False]*2, hour=7, mode="target", socTarget=80, socAssumed=40))

def open_plan(ctx, view, profile, ledger=None):
    page = ctx.new_page()
    page.goto(BASE + "/")
    page.evaluate("([s, l]) => { localStorage.setItem('wattnu.settings', JSON.stringify(s)); localStorage.setItem('wattnu.ledger', JSON.stringify(l)); }",
                  [settings(view, profile), ledger or []])
    page.goto(BASE + "/?tab=plan")
    page.wait_for_selector("text=Wanneer moet de auto klaar zijn?", timeout=20000)
    return page

def wait_plan(page):
    page.locator("[data-testid=saving]").or_(page.get_by_text("past niet")).first.wait_for(timeout=15000)
    time.sleep(0.6)

def shot(page, name):
    path = os.path.join(OUT, name + ".png")
    page.screenshot(path=path, full_page=True)
    print("shot", path)

results = []
with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 390, "height": int(os.environ.get("SHOT_H", "844"))}, device_scale_factor=2, locale="nl-NL", timezone_id="Europe/Amsterdam")

    # 1. Eenvoudig, auto zonder kenteken: direct een plan bij openen (tot 80%, morgen 07:00)
    page = open_plan(ctx, "eenvoudig", DEFAULT_PROFILE)
    wait_plan(page)
    results.append(("eenvoudig standaard", page.locator("[data-testid=saving]").inner_text()))
    shot(page, "01-eenvoudig-zonder-kenteken")

    # 2. Snelkeuze "Over 3 dagen" en kilometers 150 via plus-knoppen: advies werkt live bij
    page.click("text=Over 3 dagen")
    page.click("text=Kilometers")
    page.click("[data-testid=km-plus]"); page.click("[data-testid=km-plus]")
    wait_plan(page)
    results.append(("eenvoudig km 150 over 3 dagen", page.locator("[data-testid=saving]").inner_text()))
    shot(page, "02-eenvoudig-km-over-3-dagen")

    # 3. Draaiwiel: tik op een ander uur en zet het plan vast
    page.locator("[data-testid=wheel-hour] >> text=09:00").click()
    wait_plan(page)
    assert "09:00" in page.locator("text=Klaar op").inner_text()
    page.click("[data-testid=use-plan]")
    page.wait_for_selector("text=staat in je lijst")
    shot(page, "03-eenvoudig-plan-gebruikt")
    ledger = page.evaluate("() => JSON.parse(localStorage.getItem('wattnu.ledger'))")
    assert len(ledger) == 1 and ledger[0]["status"] == "planned", ledger
    page.close()

    # 4. Uitgebreid, zonder kenteken, uitklapper open: de vier vragen in gewone woorden
    page = open_plan(ctx, "uitgebreid", DEFAULT_PROFILE)
    wait_plan(page)
    page.click("[data-testid=car-fold]")
    page.wait_for_selector("text=Hoe snel laadt de auto thuis?")
    for q in ["Hoeveel extra laden voor de zekerheid?", "Hoe is de conditie van de accu?", "Hoe zwaar is je aansluiting thuis?"]:
        assert page.locator(f"text={q}").count() == 1, q
    body = page.inner_text("body")
    for jargon in ["SOH", "Laadvermogen AC", "Accugezondheid", "Marge"]:
        assert jargon not in body, jargon
    shot(page, "04-uitgebreid-uitklapper-open")
    page.close()

    # 5. Plug-in hybride, Eenvoudig: 80 km is meer dan de accu kan, we plannen een volle accu
    page = open_plan(ctx, "eenvoudig", PHEV)
    wait_plan(page)
    page.click("text=Kilometers")
    page.fill("[data-testid=km-input]", "80")
    wait_plan(page)
    txt = page.inner_text("body")
    # Sinds backlog 55: je kunt niet meer invullen dan een volle accu; het veld zakt terug naar het maximum.
    assert "meer kun je niet invullen" in txt and int(page.input_value("[data-testid=km-input]")) <= 60, txt[:500]
    results.append(("phev eenvoudig 80 km", page.locator("[data-testid=saving]").inner_text()))
    shot(page, "05-phev-eenvoudig-80km")
    # Eenvoudig: technische velden niet zichtbaar in de uitklapper
    page.click("[data-testid=car-fold]")
    page.wait_for_selector("text=Accu (kWh)")
    body = page.inner_text("body")
    assert "Hoe snel laadt de auto thuis?" not in body
    shot(page, "06-phev-eenvoudig-uitklapper")
    page.close()

    # 6. Plug-in hybride, Uitgebreid, vanavond laat: past het nog?
    page = open_plan(ctx, "uitgebreid", PHEV)
    wait_plan(page)
    page.click("text=Vol")
    wait_plan(page)
    results.append(("phev uitgebreid vol", page.locator("[data-testid=saving]").inner_text()))
    shot(page, "07-phev-uitgebreid-vol")
    page.close()

    # 7. Beloning na "Ja, geladen" (punt 4), in beide weergaven
    past = int(time.time() * 1000) - 3600 * 1000
    entry = dict(id="abc123", createdAt="2026-10-14T20:00:00Z", deadlineMs=past, needKwh=24, supplier="generic",
                 plannedCost=4.2, naiveCost=6.6, plannedSaving=2.4, containsForecast=False,
                 windows=[dict(startMs=past - 5 * 3600000, endMs=past - 2 * 3600000, kwh=24, forecast=False)],
                 status="planned", realisedSaving=None, auto=False, need=dict(mode="target", socNow=40, socTarget=80, km=0, kwh=0))
    for view in ["eenvoudig", "uitgebreid"]:
        page = open_plan(ctx, view, DEFAULT_PROFILE, ledger=[entry])
        page.wait_for_selector("text=Heb je geladen?")
        shot(page, f"08-{view}-heb-je-geladen")
        page.click("[data-testid=charged-yes]")
        page.wait_for_selector("[data-testid=reward]")
        reward = page.locator("[data-testid=reward]").inner_text()
        assert "€ 2,40" in reward and "36%" in reward, reward
        shot(page, f"09-{view}-beloning")
        page.close()

    browser.close()

print("\nResultaten:")
for k, v in results:
    print(f"  {k}: {v}")
print("OK")
