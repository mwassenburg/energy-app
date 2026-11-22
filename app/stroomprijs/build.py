"""Statische site 'Stroomprijs': de stroomprijs per energieleverancier, nu en de komende dagen.

Live op https://wattnu.vercel.app/stroomprijs/ . Vercel bouwt hem mee na de Expo-export (zie
app/vercel.json), dus elke forecast-commit van de dagelijkse workflow ververst ook deze pagina's.

Leest app/assets/forecast.json (beursprijs per uur, EPEX + voorspelling) en app/src/suppliers.json
(opslag en vaste kosten per leverancier) en schrijft platte HTML naar app/dist/stroomprijs/.

    python app/stroomprijs/build.py                    # bouwt naar app/dist/stroomprijs
    python app/stroomprijs/build.py --out /pad         # ander doel

De pagina's worden een paar keer per dag opnieuw gebouwd (na elke forecast-run). Het getal 'nu'
schuift tussen twee builds door via een klein script dat het juiste uur uit de ingebedde data pakt;
zonder JavaScript toont de pagina het uur van de build.
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import shutil
from pathlib import Path
from zoneinfo import ZoneInfo

APP = Path(__file__).resolve().parents[1]
FORECAST = APP / "assets" / "forecast.json"
SUPPLIERS = APP / "src" / "suppliers.json"
STATIC = Path(__file__).resolve().parent / "static"


def _amsterdam():
    """Europe/Amsterdam; zonder tz-database (kale build-image) de EU-zomertijdregel met de hand."""
    try:
        return ZoneInfo("Europe/Amsterdam")
    except Exception:
        class EU(dt.tzinfo):
            def _dst(self, d):
                y = d.year
                start = max(dt.datetime(y, 3, day) for day in range(25, 32) if dt.date(y, 3, day).weekday() == 6) + dt.timedelta(hours=1)
                end = max(dt.datetime(y, 10, day) for day in range(25, 32) if dt.date(y, 10, day).weekday() == 6) + dt.timedelta(hours=1)
                return start, end

            def utcoffset(self, d):
                return dt.timedelta(hours=1) + self.dst(d)

            def dst(self, d):
                if d is None:
                    return dt.timedelta(0)
                start, end = self._dst(d)
                u = d.replace(tzinfo=None) - dt.timedelta(hours=1)  # benadering in UTC
                return dt.timedelta(hours=1) if start <= u < end else dt.timedelta(0)

            def fromutc(self, d):
                start, end = self._dst(d)
                u = d.replace(tzinfo=None)
                return (d + dt.timedelta(hours=2 if start <= u < end else 1)).replace(tzinfo=self)

            def tzname(self, d):
                return "CEST" if self.dst(d) else "CET"
        return EU()


TZ = _amsterdam()
PREFIX = "/stroomprijs"  # pad waaronder de site draait op wattnu.vercel.app

SITE = "Stroomprijs"
BASE_URL = "https://wattnu.vercel.app"
ENERGY_TAX = 0.0916  # EUR/kWh ex btw, 2026 (gelijk aan app/src/lib.ts)
VAT = 1.21

# Prijsschaal, all-in per kWh incl. btw. Equivalent van de comfortschaal: van 'gratis' tot 'piek'.
BANDS = [
    (-99, "Negatief", "#7c3aed", "Je krijgt geld toe per kWh. Zet nu de wasmachine, vaatwasser en laadpaal aan."),
    (0.00, "Zeer goedkoop", "#15803d", "Uitstekend moment voor grote verbruikers zoals de auto of de boiler."),
    (0.18, "Goedkoop", "#22c55e", "Goed moment om de wasmachine, droger of laadpaal aan te zetten."),
    (0.24, "Gemiddeld", "#eab308", "Een normale prijs. Wil je besparen, kijk dan naar de goedkoopste uren van vandaag."),
    (0.29, "Duur", "#f97316", "Stel grote verbruikers uit als dat kan; later vandaag of vannacht is het vaak goedkoper."),
    (0.34, "Zeer duur", "#ef4444", "Beperk je verbruik nu. Wacht met laden, wassen en drogen."),
    (0.42, "Piekprijs", "#b91c1c", "Uitzonderlijk duur. Zet alles uit wat kan wachten."),
]

NAV = [("/", "Start"), ("/vandaag", "Vandaag"), ("/morgen", "Morgen"), ("/verwachting", "Verwachting"),
       ("/leveranciers", "Leveranciers"), ("/berekenen", "Berekenen"), ("/over", "Over")]
GUIDES = [("/prijsopbouw", "Prijsopbouw"), ("/negatieve-stroomprijs", "Negatieve prijzen"),
          ("/kwartierprijzen", "Kwartierprijzen"), ("/veelgestelde-vragen", "FAQ")]
DAYS_NL = ["ma", "di", "wo", "do", "vr", "za", "zo"]

e = html.escape


# ---------------------------------------------------------------- data

def load():
    fc = json.loads(FORECAST.read_text())
    sup = json.loads(SUPPLIERS.read_text())
    hours = []
    for h in fc["hours"]:
        p = h.get("price")
        if p is None or p != p:  # NaN-bewaking, zie #54
            continue
        t = dt.datetime.fromisoformat(h["time"]).astimezone(TZ)
        hours.append({"t": t, "p": float(p), "final": h.get("source") == "epex"})
    suppliers = {k: v for k, v in sup["suppliers"].items() if k != "generic"}
    generic = sup["suppliers"]["generic"]
    explain = {d["date"]: d.get("explanation", "") for d in fc.get("days", [])}
    return hours, suppliers, generic, sup["_meta"], fc["meta"], explain


def allin(beurs: float, markup: float) -> float:
    return (beurs + markup + ENERGY_TAX) * VAT


def band(price: float):
    cur = BANDS[0]
    for b in BANDS:
        if price >= b[0]:
            cur = b
    return cur


def eur(x: float, d: int = 3) -> str:
    s = f"{abs(x):.{d}f}".replace(".", ",")
    return f"{'−' if x < 0 else ''}€{s}"


def short(x: float) -> str:
    return f"{x:.2f}".replace(".", ",").replace("-", "−")


def hm(t: dt.datetime) -> str:
    return f"{t.hour}:{t.minute:02d}"


def dayname(d: dt.date, today: dt.date) -> str:
    if d == today:
        return "Vandaag"
    if d == today + dt.timedelta(days=1):
        return "Morgen"
    return f"{DAYS_NL[d.weekday()]} {d.day}/{d.month}"


class Ctx:
    def __init__(self, now: dt.datetime | None = None):
        self.hours, self.suppliers, self.generic, self.supmeta, self.fcmeta, self.explain = load()
        self.now = now or dt.datetime.now(TZ)
        self.by_day: dict[dt.date, list] = {}
        for h in self.hours:
            self.by_day.setdefault(h["t"].date(), []).append(h)
        self.days = sorted(self.by_day)
        self.today = self.now.date() if self.now.date() in self.by_day else self.days[0]
        self.tomorrow = self.today + dt.timedelta(days=1)
        cur = [h for h in self.hours if h["t"] <= self.now]
        self.cur = cur[-1] if cur and self.now.date() in self.by_day else self.by_day[self.today][0]
        self.slugs = sorted(self.suppliers, key=lambda s: self.suppliers[s]["name"].lower())

    def markup(self, slug):
        return (self.suppliers.get(slug) or self.generic)["markup"]

    def name(self, slug):
        return (self.suppliers.get(slug) or self.generic)["name"]

    def path(self, slug):
        return "/" + slug_url(self.name(slug))

    def day_stats(self, d, slug):
        hs = self.by_day.get(d, [])
        m = self.markup(slug)
        prices = [(h["t"], allin(h["p"], m)) for h in hs]
        lo = min(prices, key=lambda x: x[1])
        hi = max(prices, key=lambda x: x[1])
        mean = sum(p for _, p in prices) / len(prices)
        return {"lo": lo, "hi": hi, "mean": mean, "final": all(h["final"] for h in hs), "prices": prices}

    def cheapest_block(self, d, n=3, after=None):
        hs = [h for h in self.by_day.get(d, []) if after is None or h["t"] >= after.replace(minute=0, second=0, microsecond=0)]
        if len(hs) < n:
            return None
        best = min(range(len(hs) - n + 1), key=lambda i: sum(h["p"] for h in hs[i:i + n]))
        return hs[best]["t"], hs[best + n - 1]["t"] + dt.timedelta(hours=1)

    def client_data(self):
        return {
            "tax": ENERGY_TAX, "vat": VAT,
            "bands": [[b[0], b[1], b[2], b[3]] for b in BANDS],
            "hours": {h["t"].strftime("%Y-%m-%dT%H"): round(h["p"], 5) for h in self.hours},
            "now": self.cur["t"].strftime("%Y-%m-%dT%H"),
            "final": [d.isoformat() for d in self.days if all(h["final"] for h in self.by_day[d])],
            "sup": {s: [self.name(s), self.markup(s), PREFIX + self.path(s)] for s in [*self.slugs, "generic"]},
            "base": PREFIX,
        }


def url(path: str) -> str:
    return PREFIX + ("/" if path == "/" else path)


def prefixed(htm: str) -> str:
    """Alle interne links en bestanden onder PREFIX hangen; externe links (https://) blijven staan."""
    for attr in ("href", "src"):
        htm = htm.replace(f'{attr}="/"', f'{attr}="{PREFIX}/"')
        htm = htm.replace(f'{attr}="/', f'{attr}="{PREFIX}/').replace(f'{attr}="{PREFIX}/{PREFIX.strip("/")}/', f'{attr}="{PREFIX}/')
    return htm


def slug_url(name: str) -> str:
    out = "".join(c if c.isalnum() else "-" for c in name.lower())
    while "--" in out:
        out = out.replace("--", "-")
    return out.strip("-")


# ---------------------------------------------------------------- components

def page(ctx: Ctx, path: str, title: str, desc: str, body: str, data: bool = False, head_extra: str = "") -> str:
    full_title = title if path == "/" else f"{title} | {SITE}"
    nav = "\n".join(f'<a href="{h}"{" aria-current=page" if h == path else ""}>{e(t)}</a>' for h, t in NAV)
    guides = " ".join(f'<a href="{h}">{e(t)}</a>' for h, t in GUIDES)
    script = ""
    if data:
        script = f'<script>window.SP={json.dumps(ctx.client_data(), separators=(",", ":"))};</script>\n<script src="/live.js" defer></script>'
    return f"""<!DOCTYPE html>
<html lang="nl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>{e(full_title)}</title>
<meta name="description" content="{e(desc)}">
<link rel="canonical" href="{BASE_URL}{url(path)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="{SITE}">
<meta property="og:locale" content="nl_NL">
<meta property="og:url" content="{BASE_URL}{url(path)}">
<meta property="og:title" content="{e(full_title)}">
<meta property="og:description" content="{e(desc)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="stylesheet" href="/style.css?v=2">
<script>try{{if(localStorage.getItem('sp-sup'))document.documentElement.classList.add('sp-has-sup')}}catch(e){{}}</script>
{head_extra}</head>
<body>
<header class="site-header">
<div class="container header-inner">
<a class="brand" href="/"><img class="brand-logo" src="/logo.svg" alt="{SITE}" width="190" height="28"></a>
<button class="menu-toggle" aria-label="Menu" aria-expanded="false"><span></span><span></span><span></span></button>
<nav class="main-nav">
{nav}
</nav>
</div>
</header>
<main class="container">
{body}
</main>
<footer class="site-footer">
<div class="container">
<p class="footer-source">{source_note(ctx)}</p>
<p class="footer-disclaimer">Een onafhankelijke informatiesite, niet verbonden aan een energieleverancier. Tarieven van leveranciers kunnen wijzigen; controleer altijd de actuele prijs bij je leverancier voordat je een besluit neemt.</p>
<p class="footer-guides"><span class="footer-guides-k">Uitleg:</span> {guides}</p>
<p class="footer-legal"><a href="/berekenen">Stroomprijs berekenen</a> <a href="/verwachting">Verwachting</a> <a href="/leveranciers">Alle leveranciers</a> <a href="/over">Over</a></p>
<p class="footer-copy">&copy; {ctx.today.year} {SITE}</p>
</div>
</footer>
<script src="/menu.js" defer></script>
{script}
</body>
</html>
"""


def source_note(ctx: Ctx) -> str:
    return (f"Beursprijs: EPEX day-ahead Nederland via energy-charts.info en SMARD.de (CC BY 4.0), "
            f"na de veiling van 13:00 definitief, daarna een eigen voorspelling. Opslag en vaste kosten per leverancier: "
            f"overstappen.nl, peildatum {e(ctx.supmeta.get('updated', '?'))}. "
            f"De prijs per kWh is inclusief opslag, energiebelasting ({eur(ENERGY_TAX, 4)} ex btw) en 21% btw, "
            f"exclusief vaste kosten en de vermindering energiebelasting.")


def hero(h1: str, lede: str) -> str:
    return f'<section class="hero">\n<h1>{h1}</h1>\n<p class="lede">{lede}</p>\n</section>'


def badge(ctx: Ctx, slug: str) -> str:
    price = allin(ctx.cur["p"], ctx.markup(slug))
    lo, label, color, advice = band(price)
    return f"""<div class="sp-badge" style="--sp-color: {color}" data-sp-now="{slug}">
<div class="sp-badge-main">
<span class="sp-badge-k">Nu per kWh</span>
<span class="sp-badge-price js-price">{eur(price)}</span>
</div>
<div class="sp-badge-body">
<div class="sp-badge-label js-label">{label}</div>
<div class="sp-badge-caption">Nu · <span class="js-time">{hm(ctx.cur['t'])}</span></div>
<div class="sp-badge-air">Beursprijs: <span class="js-beurs">{eur(ctx.cur['p'])}</span></div>
<p class="sp-badge-advice js-advice">{advice}</p>
</div>
</div>"""


MINE_EXTRA = {
    "now": "Vandaag",
    "today": "Vandaag",
    "tomorrow": "Morgen",
    "forecast": "Komende 7 dagen",
}


def my_block(ctx: Ctx, where: str) -> str:
    """Blok met de prijs nu bij de gekozen leverancier, met keuzeknoppen zoals in de app.

    Zonder keuze (of zonder JavaScript) toont het blok een oproep om je energiemaatschappij te kiezen.
    """
    opts = [("generic", "Anders / weet ik niet")] + [(s, ctx.name(s)) for s in ctx.slugs]
    pills = "\n".join(f'<button type="button" class="sp-choice" data-sup="{s}" aria-pressed="false">{e(n)}</button>' for s, n in opts)
    return f"""<section class="panel hero-panel sp-mine" data-sp-mine data-where="{where}">
<div class="sp-mine-empty">
<h2>Wat kost stroom nu bij jouw energiemaatschappij?</h2>
<div class="sp-cta">
<p class="sp-cta-text">Kies je energiemaatschappij en zie op elke pagina je eigen prijs per kWh, inclusief opslag, energiebelasting en btw.</p>
<a class="sp-btn js-pick-open" href="/leveranciers" aria-expanded="false">Kies je energiemaatschappij</a>
</div>
</div>
<div class="sp-mine-chosen">
<div class="sp-mine-head">
<h2>Stroomprijs nu bij <span class="js-mine-name">jouw energiemaatschappij</span></h2>
<button type="button" class="sp-switch js-pick-open" aria-expanded="false">Wijzig</button>
</div>
{badge(ctx, "generic")}
<div class="sp-minmax"><div class="sp-minmax-item"><span class="sp-minmax-k js-mine-k">{MINE_EXTRA[where]}</span><span class="sp-minmax-v js-mine-extra"></span></div></div>
<p class="hero-cta"><a class="js-mine-link" href="/leveranciers">Bekijk alle leveranciers &rarr;</a></p>
</div>
<div class="sp-picker" hidden>
<p class="sp-picker-k">Kies je energiemaatschappij</p>
<div class="sp-picker-pills">
{pills}
</div>
<p class="note sp-picker-note">Alleen dynamische contracten. Je keuze wordt alleen in deze browser bewaard.</p>
</div>
</section>"""


def pill(price: float, slug: str | None = None, live: bool = False) -> str:
    _, label, color, _ = band(price)
    attr = f' data-sp-pill="{slug}"' if live and slug else ""
    return f'<span class="sp-pill" style="background: {color}"{attr}>{eur(price)}</span>'


def supplier_row(ctx: Ctx, slug: str, now_price: float, label: str, range_html: str, live=False) -> str:
    s = ctx.suppliers[slug]
    tag = '<span class="sp-row-tag" title="Rekent af per kwartier">kwartier</span>' if s.get("quarter") else ""
    attr = f' data-sp-label="{slug}"' if live else ""
    return f"""<a class="sp-row" href="{ctx.path(slug)}" data-sp-row="{slug}">
<span class="sp-row-name">{e(s['name'])}{tag}</span>
<span class="sp-row-now">{pill(now_price, slug, live)}<span class="sp-row-label"{attr}>{e(label)}</span></span>
<span class="sp-row-range">{range_html}</span>
</a>"""


def hi_lo(st) -> str:
    return (f'<span class="sp-row-lo">{eur(st["lo"][1])}</span>'
            f'<span class="sp-row-hi">{eur(st["hi"][1])}</span>')


def supplier_list_now(ctx: Ctx, slugs) -> str:
    rows = []
    for s in slugs:
        p = allin(ctx.cur["p"], ctx.markup(s))
        rows.append(supplier_row(ctx, s, p, band(p)[1], hi_lo(ctx.day_stats(ctx.today, s)), live=True))
    return '<div class="sp-list">\n' + "\n".join(rows) + "\n</div>"


def list_head(left="Leverancier", mid="Nu per kWh", right="Laagste · Hoogste vandaag") -> str:
    return f'<div class="sp-list-head"><span>{left}</span><span>{mid}</span><span>{right}</span></div>'


def chips(ctx: Ctx, slugs, more=True) -> str:
    out = [f'<a class="chip" href="{ctx.path(s)}">{e(ctx.name(s))}</a>' for s in slugs]
    if more:
        out.append('<a class="chip chip-more" href="/leveranciers">Alle leveranciers &rarr;</a>')
    return '<div class="chip-row">\n' + "\n".join(out) + "\n</div>"


def info_note(ctx: Ctx) -> str:
    return f'<section class="panel"><p class="note">{source_note(ctx)}</p></section>'


HORIZON_NOTE = ("De prijzen van morgen worden rond 13:00 vastgesteld op de EPEX-beurs. Alles daarna is een "
                "voorspelling: de eerste dagen redelijk scherp, verder vooruit steeds onzekerder.")


# ---------------------------------------------------------------- pages

def p_home(ctx: Ctx) -> str:
    body = hero("Stroomprijs", "Zie wat een kWh stroom je echt kost bij jouw energieleverancier, nu en de komende dagen.")
    body += f"""
{my_block(ctx, "now")}
<section class="panel">
<h2>Stroomprijs per leverancier</h2>
<p class="note sp-list-cap">Prijs per kWh nu, met de laagste en hoogste van vandaag. Alle prijzen inclusief belasting en btw.</p>
{list_head()}
{supplier_list_now(ctx, ctx.slugs)}
<p class="note"><a href="/vandaag">Goedkoopste leverancier vandaag &rarr;</a></p>
</section>
{info_note(ctx)}"""
    return page(ctx, "/", f"{SITE}: wat kost een kWh stroom nu echt?",
                "Zie wat stroom je nu echt kost bij jouw dynamische energieleverancier, per uur en de komende dagen.",
                body, data=True)


def p_list(ctx: Ctx) -> str:
    body = hero("Stroomprijs per leverancier", "Alle dynamische energieleveranciers die we volgen, met de prijs per kWh van dit moment.")
    body += f"""
<section class="panel">
<p class="note sp-list-cap">Prijs per kWh nu, met de laagste en hoogste van vandaag.</p>
{list_head()}
{supplier_list_now(ctx, ctx.slugs)}
</section>
{info_note(ctx)}"""
    return page(ctx, "/leveranciers", "Stroomprijs per leverancier",
                "De actuele stroomprijs per kWh bij alle dynamische energieleveranciers in Nederland.", body, data=True)


def p_ranked(ctx: Ctx, d: dt.date, path: str) -> str:
    is_today = d == ctx.today
    word = "vandaag" if is_today else "morgen"
    final = ctx.day_stats(d, ctx.slugs[0])["final"]
    stats = {s: ctx.day_stats(d, s) for s in ctx.slugs}
    order = sorted(ctx.slugs, key=lambda s: (stats[s]["mean"], ctx.name(s)))
    rows = [supplier_row(ctx, s, stats[s]["mean"], "gemiddeld", hi_lo(stats[s])) for s in order]
    status = ("Definitieve beursprijzen." if final else
              "Nog een voorspelling: de definitieve prijzen voor morgen komen rond 13:00 binnen.")
    lede = (f"Wat een kWh {word} gemiddeld kost bij elke dynamische leverancier, goedkoopste eerst. "
            f"{ctx.explain.get(d.isoformat(), '')}").strip()
    blk = ctx.cheapest_block(d, 3)
    blk_html = f"<p>Goedkoopste 3 uur {word}: <strong>{hm(blk[0])} tot {hm(blk[1])}</strong>. Dat geldt bij elke dynamische leverancier, want ze rekenen allemaal met dezelfde beursprijs.</p>" if blk else ""
    nav = ('<a href="/morgen">Morgen &rarr;</a> &middot; <a href="/verwachting">Verwachting &rarr;</a>' if is_today
           else '<a href="/vandaag">Vandaag</a> &middot; <a href="/verwachting">Verwachting &rarr;</a>')
    body = hero(f"Stroomprijs {word}", e(lede))
    body += f"""
{my_block(ctx, "today" if is_today else "tomorrow")}
<section class="panel">
<p class="note sp-list-cap">{dayname(d, ctx.today)} {d.day}/{d.month}. Gerangschikt op de gemiddelde prijs per kWh, goedkoopste eerst. {status}</p>
{list_head(mid="Gemiddeld per kWh", right=f"Laagste · Hoogste")}
<div class="sp-list">
{chr(10).join(rows)}
</div>
<p class="note">{nav}</p>
</section>
<section class="panel">{blk_html}<p class="note">{HORIZON_NOTE}</p></section>
{info_note(ctx)}"""
    return page(ctx, path, f"Stroomprijs {word}, per leverancier",
                f"Wat een kWh stroom {word} kost bij elke dynamische energieleverancier, goedkoopste eerst.", body, data=True)


def p_forecast(ctx: Ctx) -> str:
    days = ctx.days[:7]
    rows = []
    best = {}
    for s in ctx.slugs:
        m = ctx.markup(s)
        cand = [(h["t"], allin(h["p"], m)) for d in days for h in ctx.by_day[d] if h["t"] >= ctx.cur["t"]]
        best[s] = min(cand, key=lambda x: x[1])
    for s in sorted(ctx.slugs, key=lambda s: (best[s][1], ctx.name(s))):
        t, p = best[s]
        rows.append(supplier_row(ctx, s, p, "laagste", f"{dayname(t.date(), ctx.today)} · {hm(t)}"))
    body = hero("Stroomprijs-verwachting: de komende 7 dagen",
                "Wanneer stroom de komende week het goedkoopst is, en wat je dan per kWh betaalt bij elke leverancier.")
    body += f"""
{my_block(ctx, "forecast")}
<section class="panel">
<p class="note sp-list-cap">Gerangschikt op de laagste verwachte prijs per kWh in de komende 7 dagen.</p>
{list_head(mid="Laagste per kWh", right="Wanneer")}
<div class="sp-list">
{chr(10).join(rows)}
</div>
<p class="note"><a href="/vandaag">Vandaag</a> &middot; <a href="/morgen">Morgen</a></p>
</section>
<section class="panel"><p class="note">{HORIZON_NOTE}</p></section>
{info_note(ctx)}"""
    return page(ctx, "/verwachting", "7-daagse stroomprijs-verwachting, per leverancier",
                "Wanneer stroom de komende 7 dagen het goedkoopst is, per dynamische energieleverancier.", body, data=True)


def p_supplier(ctx: Ctx, slug: str) -> str:
    s = ctx.suppliers[slug]
    name = e(s["name"])
    m = s["markup"]
    st_t = ctx.day_stats(ctx.today, slug)
    tom = ctx.tomorrow in ctx.by_day
    st_m = ctx.day_stats(ctx.tomorrow, slug) if tom else None

    def mm(st):
        return (f'Laagste <strong>{eur(st["lo"][1])}</strong> om {hm(st["lo"][0])} · '
                f'Hoogste {eur(st["hi"][1])} om {hm(st["hi"][0])}')

    minmax = f"""<div class="sp-minmax">
<p class="sp-minmax-cap">Stroomprijs bij {name}, laagste &amp; hoogste</p>
<div class="sp-minmax-item"><span class="sp-minmax-k">Vandaag</span><span class="sp-minmax-v">{mm(st_t)}</span></div>
{f'<div class="sp-minmax-item"><span class="sp-minmax-k">Morgen{"" if st_m["final"] else " (verwachting)"}</span><span class="sp-minmax-v">{mm(st_m)}</span></div>' if st_m else ''}
</div>"""

    blk = ctx.cheapest_block(ctx.today, 3, after=ctx.cur["t"]) or ctx.cheapest_block(ctx.tomorrow, 3)
    blk_txt = f"{dayname(blk[0].date(), ctx.today)} {hm(blk[0])}–{hm(blk[1])}" if blk else "–"
    fixed = s.get("fixed")
    q = s.get("quarter")
    afr = "Per kwartier" if q else ("Per uur" if q is False else "Onbekend")
    cond = f"""<section class="panel">
<h2>Tarief</h2>
<div class="sp-conditions">
<span class="sp-cond"><span class="sp-cond-k">Beursprijs nu</span><span class="sp-cond-v js-beurs-2">{eur(ctx.cur['p'])}</span></span>
<span class="sp-cond"><span class="sp-cond-k">Opslag</span><span class="sp-cond-v">{eur(m * VAT)}</span></span>
<span class="sp-cond"><span class="sp-cond-k">Energiebelasting</span><span class="sp-cond-v">{eur(ENERGY_TAX * VAT)}</span></span>
<span class="sp-cond"><span class="sp-cond-k">Vaste kosten</span><span class="sp-cond-v">{f'{eur(fixed, 2)}<small>/mnd</small>' if fixed else '–'}</span></span>
<span class="sp-cond"><span class="sp-cond-k"><a class="sp-xlink" href="/kwartierprijzen">Afrekening</a></span><span class="sp-cond-v">{afr}{'<span class="sp-tag">kwartier</span>' if q else ''}</span></span>
<span class="sp-cond"><span class="sp-cond-k">Goedkoopste 3 uur</span><span class="sp-cond-v">{blk_txt}</span></span>
</div>
<p class="note">Opslag en energiebelasting inclusief 21% btw. De opslag is wat {name} per kWh bovenop de beursprijs rekent, volgens overstappen.nl op {e(ctx.supmeta.get('updated', '?'))}. Vaste kosten en de vermindering energiebelasting zitten niet in de prijs per kWh. <a href="/prijsopbouw">Zo is de prijs opgebouwd</a>.</p>
</section>"""

    prices = st_t["prices"]
    lo, hi = min(p for _, p in prices), max(p for _, p in prices)
    span = (hi - lo) or 1
    bars = []
    for t, p in prices:
        h = 12 + 88 * (p - lo) / span  # relatief binnen de dag: daar zit de keuze voor de gebruiker
        cur = " is-now" if t == ctx.cur["t"] else ""
        bars.append(f'<div class="sp-bar{cur}" title="{hm(t)} · {eur(p)} per kWh"><span class="sp-bar-val">{short(p)}</span>'
                    f'<div class="sp-bar-fill" style="height: {h:.0f}%; background: {band(p)[2]}"></div>'
                    f'<span class="sp-bar-hour">{hm(t)}</span></div>')
    hourly = f"""<section class="panel">
<h2>Per uur vandaag</h2>
<div class="sp-hourly" data-day="{ctx.today.isoformat()}">
{chr(10).join(bars)}
</div>
<p class="sp-chart-key">De balken tonen de prijs per kWh bij {name}, in euro, per uur, van de laagste tot de hoogste van vandaag. Het huidige uur is omlijnd.</p>
</section>"""

    tiles = []
    for d in ctx.days[:7]:
        st = ctx.day_stats(d, slug)
        tiles.append(f"""<div class="sp-day{'' if st['final'] else ' indicative'}">
<div class="sp-day-name">{dayname(d, ctx.today)}</div>
<div class="sp-day-src">{'beurs' if st['final'] else 'verwachting'}</div>
<div class="sp-day-mean" style="background: {band(st['mean'])[2]}">{eur(st['mean'])}</div>
<div class="sp-day-range">{short(st['lo'][1])} · {short(st['hi'][1])}</div>
</div>""")
    days = f"""<section class="panel">
<h2>Komende dagen</h2>
<div class="sp-days">
{chr(10).join(tiles)}
</div>
<p class="sp-days-key"><span class="sp-days-key-dot"></span> Gemiddeld per kWh &mdash; Laagste · Hoogste</p>
<p class="note">{HORIZON_NOTE}</p>
</section>"""

    near = sorted((x for x in ctx.slugs if x != slug), key=lambda x: (abs(ctx.markup(x) - m), ctx.name(x)))[:6]
    cheaper = sum(1 for x in ctx.slugs if ctx.markup(x) < m)
    rank = f"{name} heeft de {'laagste' if cheaper == 0 else f'{cheaper + 1}e laagste'} opslag van de {len(ctx.slugs)} dynamische leveranciers die we volgen."
    related = f"""<section class="panel related-links">
<h2>Stroomprijs bij andere leveranciers</h2>
<p class="note sp-list-cap">{rank}</p>
{chips(ctx, near)}
</section>"""

    body = hero(f"Stroomprijs bij {name}", f"{name} · dynamisch contract · NL")
    body += f'''\n<p class="sp-make-mine"><button type="button" class="sp-switch js-make-mine" data-sup="{slug}">Maak {name} mijn energiemaatschappij</button><span class="sp-is-mine" hidden>&#10003; Jouw energiemaatschappij</span></p>'''
    body += f"""
<section class="panel highlight-panel">
{badge(ctx, slug)}
{minmax}
</section>
{cond}
{hourly}
{days}
{related}
<section class="panel"><p class="note">Heb je een vast of variabel contract bij {name}? Dan betaal je een vast tarief per kWh en gelden de prijzen op deze pagina niet voor jou.</p></section>
{info_note(ctx)}"""
    return page(ctx, ctx.path(slug), f"Stroomprijs bij {s['name']} nu en vandaag",
                f"Wat een kWh stroom nu kost bij {s['name']} (dynamisch), per uur vandaag en de komende dagen.",
                body, data=True)


def p_calc(ctx: Ctx) -> str:
    opts = "\n".join(f'<option value="{ctx.markup(s)}"{" selected" if s == "generic" else ""}>{e(ctx.name(s))}</option>'
                     for s in ["generic", *ctx.slugs])
    rows = []
    for i, (lo, label, color, advice) in enumerate(BANDS):
        nxt = BANDS[i + 1][0] if i + 1 < len(BANDS) else None
        rng = "&lt; €0,00" if lo < -1 else (f"{eur(lo, 2)} – {eur(nxt, 2)}" if nxt is not None else f"≥ {eur(lo, 2)}")
        rows.append(f'<tr><td><span class="calc-dot" style="background: {color}"></span>{rng}</td><td><strong>{label}</strong> {advice}</td></tr>')
    body = hero("Stroomprijs berekenen", "Vul de beursprijs in en kies je leverancier, en zie meteen wat een kWh je kost.")
    body += f"""
<section class="panel">
<div class="calc">
<div class="calc-fields">
<label class="calc-field"><span class="calc-label">Beursprijs (EPEX)</span>
<span class="calc-inputrow"><span class="calc-suffix">€</span><input class="calc-input" id="c-beurs" type="number" step="0.001" value="{ctx.cur['p']:.3f}"><span class="calc-suffix">/kWh</span></span></label>
<label class="calc-field"><span class="calc-label">Leverancier</span>
<select class="calc-input calc-select" id="c-sup">{opts}</select></label>
<label class="calc-field"><span class="calc-label">Verbruik</span>
<span class="calc-inputrow"><input class="calc-input" id="c-kwh" type="number" step="0.5" value="10"><span class="calc-suffix">kWh</span></span></label>
</div>
<div class="calc-result" id="c-out" style="--sp-color: #eab308">
<span class="calc-result-k">Per kWh</span>
<span class="calc-result-v" id="c-price">—</span>
<span class="calc-result-alt" id="c-total">—</span>
<span class="calc-cat" id="c-label">—</span>
</div>
</div>
<p class="note calc-note">Prijs per kWh = (beursprijs + opslag + energiebelasting {eur(ENERGY_TAX, 4)}) × 1,21. De beursprijs staat standaard op het huidige uur.</p>
</section>
<section class="panel">
<h2>Prijsschaal</h2>
<table class="calc-table"><thead><tr><th>Prijs per kWh</th><th>Wat betekent het</th></tr></thead><tbody>
{chr(10).join(rows)}
</tbody></table>
</section>"""
    js = """<script>
(function(){var B=%s,T=%s,V=%s;
function band(p){var c=B[0];B.forEach(function(b){if(p>=b[0])c=b;});return c;}
function f(x){return (x<0?'−':'')+'€'+Math.abs(x).toFixed(3).replace('.',',');}
function run(){var b=parseFloat(document.getElementById('c-beurs').value),m=parseFloat(document.getElementById('c-sup').value),k=parseFloat(document.getElementById('c-kwh').value);
if(isNaN(b)){return;}var p=(b+m+T)*V,c=band(p);document.getElementById('c-out').style.setProperty('--sp-color',c[2]);
document.getElementById('c-price').textContent=f(p);document.getElementById('c-label').textContent=c[1];
document.getElementById('c-total').textContent=isNaN(k)?'':(k+' kWh kost '+('€'+(p*k).toFixed(2).replace('.',',')));}
['c-beurs','c-sup','c-kwh'].forEach(function(id){document.getElementById(id).addEventListener('input',run);});run();})();
</script>""" % (json.dumps([[b[0], b[1], b[2]] for b in BANDS]), ENERGY_TAX, VAT)
    return page(ctx, "/berekenen", "Stroomprijs berekenen",
                "Reken uit wat een kWh stroom kost bij jouw dynamische leverancier, inclusief opslag, energiebelasting en btw.",
                body + js)


def text_page(ctx, path, title, desc, h1, paras, aside=True, head_extra="") -> str:
    inner = "\n".join(paras)
    guides = " ".join(f'<a class="chip" href="{h}">{e(t)}</a>' for h, t in GUIDES if h != path)
    body = hero(h1, "") .replace('<p class="lede"></p>', "")
    body += f'\n<section class="panel article">\n{inner}\n</section>'
    if aside:
        body += f'\n<section class="panel related-links"><h2>Uitleg</h2><div class="chip-row">{guides}</div></section>'
        body += f'\n<section class="panel related-links"><h2>Stroomprijs per leverancier</h2>{chips(ctx, ctx.slugs[:8])}</section>'
    return page(ctx, path, title, desc, body, head_extra=head_extra)


FAQ = [
    ("Waarom verschilt de prijs per leverancier zo weinig?",
     "Alle dynamische leveranciers rekenen met dezelfde beursprijs van EPEX. Ze verschillen alleen in de opslag per kWh "
     "(meestal 1 tot 3 cent) en in de vaste kosten per maand. Over een heel jaar kan dat toch tientallen euro's schelen."),
    ("Is dit de prijs die ik echt betaal?",
     "Bijna. De prijs per kWh hier is beursprijs plus opslag plus energiebelasting, met 21% btw. Daarbovenop komen vaste "
     "leveringskosten en netbeheerkosten per maand, en je krijgt de vermindering energiebelasting terug. Die staan los van je verbruik."),
    ("Wanneer zijn de prijzen van morgen bekend?",
     "De day-ahead veiling van EPEX sluit om 12:00; de uitslag is meestal rond 13:00 binnen. Daarna zijn de prijzen van "
     "morgen definitief. Daarvoor tonen we een voorspelling."),
    ("Hoe betrouwbaar is de verwachting?",
     "Morgen en overmorgen zijn redelijk scherp; verder vooruit wordt het onzekerder, vooral door wind en zon. De tegels "
     "met 'verwachting' zijn daarom lichter weergegeven."),
    ("Geldt dit ook voor een vast of variabel contract?",
     "Nee. Bij een vast of variabel contract betaal je een vast tarief per kWh, ongeacht het uur. Deze site gaat over dynamische contracten."),
    ("Wat betekent 'kwartier' bij een leverancier?",
     "Sinds oktober 2025 stelt de beurs prijzen per kwartier vast. Sommige leveranciers rekenen ook per kwartier af, andere "
     "middelen per uur. Wij tonen uurprijzen; per kwartier kan het iets afwijken."),
]


def p_faq(ctx):
    paras = [f'<div class="sp-faq"><h2 class="sp-faq-q">{e(q)}</h2><p class="sp-faq-a">{e(a)}</p></div>' for q, a in FAQ]
    ld = {"@context": "https://schema.org", "@type": "FAQPage",
          "mainEntity": [{"@type": "Question", "name": q, "acceptedAnswer": {"@type": "Answer", "text": a}} for q, a in FAQ]}
    return text_page(ctx, "/veelgestelde-vragen", "Stroomprijs: veelgestelde vragen",
                     "Antwoorden op veelgestelde vragen over dynamische stroomprijzen per leverancier.",
                     "Stroomprijs: veelgestelde vragen", paras,
                     head_extra=f'<script type="application/ld+json">{json.dumps(ld, ensure_ascii=False)}</script>\n')


def p_about(ctx):
    return text_page(ctx, "/over", "Over", "Over deze site en de bronnen.", "Over Stroomprijs", [
        "<p>Met een dynamisch energiecontract verandert je stroomprijs elk uur. Deze site laat per leverancier zien wat een "
        "kWh je nu kost, wanneer het vandaag en morgen het goedkoopst is, en wat de verwachting is voor de komende week.</p>",
        f"<p>{source_note(ctx)}</p>",
        "<p>De pagina's worden meerdere keren per dag bijgewerkt. Het zijn berekende prijzen, geen officiële tarieven van de "
        "leverancier; die kunnen afwijken.</p>"])


def p_guide_buildup(ctx):
    ex = ctx.cur["p"]
    m = ctx.generic["markup"]
    return text_page(ctx, "/prijsopbouw", "Zo is de stroomprijs opgebouwd", "Uit welke delen de dynamische stroomprijs per kWh bestaat.",
                     "Zo is de stroomprijs opgebouwd", [
        "<p>Een dynamische stroomprijs per kWh bestaat uit vier delen:</p>",
        "<ol><li><strong>Beursprijs</strong>: de uitkomst van de EPEX day-ahead veiling, per uur of kwartier.</li>"
        "<li><strong>Opslag</strong>: wat je leverancier per kWh rekent, vaak 1 tot 3 cent.</li>"
        f"<li><strong>Energiebelasting</strong>: in 2026 {eur(ENERGY_TAX, 4)} per kWh, exclusief btw.</li>"
        "<li><strong>Btw</strong>: 21% over de drie delen hierboven.</li></ol>",
        f"<p>Voorbeeld met de beursprijs van nu ({eur(ex)}) en een gemiddelde opslag ({eur(m, 4)}): "
        f"({eur(ex)} + {eur(m, 4)} + {eur(ENERGY_TAX, 4)}) × 1,21 = <strong>{eur(allin(ex, m))}</strong> per kWh.</p>",
        "<p>Los van je verbruik betaal je vaste leveringskosten en netbeheerkosten per maand, en krijg je de vermindering "
        "energiebelasting terug. Die staan niet in de prijs per kWh op deze site.</p>"])


def p_guide_negative(ctx):
    return text_page(ctx, "/negatieve-stroomprijs", "Negatieve stroomprijs: hoe zit het?", "Wat een negatieve stroomprijs is en wanneer je er iets aan hebt.",
                     "Negatieve stroomprijs", [
        "<p>Op zonnige en winderige momenten is er soms meer stroom dan er gevraagd wordt. De beursprijs kan dan onder nul zakken.</p>",
        "<p>Let op: de energiebelasting en de opslag blijven gewoon gelden. Een beursprijs van −2 cent betekent dus meestal nog "
        "geen negatieve prijs voor jou. Pas als de beursprijs dieper zakt dan opslag plus energiebelasting, krijg je echt geld toe per kWh.</p>",
        "<p>Heb je zonnepanelen met een dynamisch contract, dan kan terugleveren op die momenten juist geld kosten. Veel omvormers en "
        "apps kunnen terugleveren dan automatisch beperken.</p>"])


def p_guide_quarter(ctx):
    q = [ctx.name(s) for s in ctx.slugs if ctx.suppliers[s].get("quarter")]
    return text_page(ctx, "/kwartierprijzen", "Kwartierprijzen bij dynamische contracten", "Wat kwartierprijzen zijn en welke leveranciers per kwartier afrekenen.",
                     "Kwartierprijzen", [
        "<p>Sinds 1 oktober 2025 stelt de Europese day-ahead markt prijzen per kwartier vast in plaats van per uur. Binnen een "
        "uur kunnen de vier kwartieren dus verschillen.</p>",
        "<p>Niet elke leverancier geeft dat door. Sommige rekenen per kwartier af, andere middelen de kwartieren tot een uurprijs. "
        "Op deze site tonen we uurprijzen.</p>",
        f"<p>Leveranciers die volgens onze gegevens per kwartier afrekenen: {e(', '.join(q)) if q else 'nog onbekend'}. "
        "Bij de andere leveranciers is de afrekening per uur of nog niet vastgesteld.</p>"])


# ---------------------------------------------------------------- build

def build(out: Path, now: dt.datetime | None = None):
    ctx = Ctx(now)
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    pages = {
        "/": p_home(ctx), "/leveranciers": p_list(ctx),
        "/vandaag": p_ranked(ctx, ctx.today, "/vandaag"),
        "/verwachting": p_forecast(ctx), "/berekenen": p_calc(ctx), "/over": p_about(ctx),
        "/veelgestelde-vragen": p_faq(ctx), "/prijsopbouw": p_guide_buildup(ctx),
        "/negatieve-stroomprijs": p_guide_negative(ctx), "/kwartierprijzen": p_guide_quarter(ctx),
    }
    if ctx.tomorrow in ctx.by_day:
        pages["/morgen"] = p_ranked(ctx, ctx.tomorrow, "/morgen")
    for s in ctx.slugs:
        pages[ctx.path(s)] = p_supplier(ctx, s)
    for path, htm in pages.items():
        f = out / ("index.html" if path == "/" else f"{path.strip('/')}.html")
        f.write_text(prefixed(htm))
    for f in STATIC.iterdir():
        shutil.copy(f, out / f.name)
    stamp = ctx.now.date().isoformat()
    (out / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
                                     + "\n".join(f"<url><loc>{BASE_URL}{url(p)}</loc><lastmod>{stamp}</lastmod></url>" for p in pages)
                                     + "\n</urlset>\n")
    return len(pages)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(APP / "dist" / "stroomprijs"))
    ap.add_argument("--now", help="ISO-tijd om mee te bouwen (test), standaard nu")
    a = ap.parse_args()
    n = build(Path(a.out), dt.datetime.fromisoformat(a.now).astimezone(TZ) if a.now else None)
    print(f"{n} pagina's geschreven naar {a.out}")
