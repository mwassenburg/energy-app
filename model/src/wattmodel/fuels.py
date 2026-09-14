"""Brandstof- en CO2-prijzen als niveau-voorspellers.

De duurste centrale die nog aan moet zet de stroomprijs (merit order). In NL en DE is dat
vrijwel altijd een gascentrale, dus de marginale kosten zijn ongeveer
    TTF (EUR/MWh_th) / rendement (~0.55) + EUA (EUR/t) * 0.37 t/MWh.
Kolen zit in de merit order onder gas en is in NL zelden prijszettend; bovendien is er geen
gratis dagelijkse API2-reeks meer (Yahoo MTF=F stopte eind 2025). Daarom: gas en CO2.

Bronnen (gratis, dagelijks, via yfinance):
  TTF=F  ICE Endex Dutch TTF front month, EUR/MWh, sinds okt 2017
  CO2.L  WisdomTree Carbon ETC (volgt EUA-futures), proxy voor de EUA-prijs, sinds okt 2021
Beide worden per kalenderdag doorgetrokken (weekend = laatste slot). Als features gebruiken we
de waarde op de ankerdag: voor dag +1..+7 is de beste schatting van de gasprijs de gasprijs van
vandaag (random walk), dus geen lookahead.
"""
from __future__ import annotations

import logging

import pandas as pd

from .data import DATA_DIR

log = logging.getLogger(__name__)
FUELS_PATH = DATA_DIR / "fuels.parquet"
TICKERS = {"ttf": "TTF=F", "eua": "CO2.L"}


def fetch() -> pd.DataFrame:
    import yfinance as yf

    cols = {}
    for name, t in TICKERS.items():
        h = yf.Ticker(t).history(period="max", interval="1d", auto_adjust=False)
        s = h["Close"].copy()
        s.index = pd.DatetimeIndex(s.index.tz_localize(None).normalize())
        cols[name] = s[~s.index.duplicated()]
    df = pd.DataFrame(cols)
    full = pd.date_range(df.index.min(), pd.Timestamp.today().normalize() + pd.Timedelta(days=8), freq="D")
    df = df.reindex(full).ffill()
    df.index.name = "day"
    return df


def load(refresh: bool = False) -> pd.DataFrame:
    if refresh or not FUELS_PATH.exists():
        try:
            df = fetch()
            df.to_parquet(FUELS_PATH)
            log.info("fuels: %s..%s ttf=%.1f eua=%.1f", df.index.min().date(), df.dropna().index.max().date(),
                     df["ttf"].dropna().iloc[-1], df["eua"].dropna().iloc[-1])
        except Exception as e:  # noqa: BLE001
            if not FUELS_PATH.exists():
                raise
            log.warning("fuels refresh failed (%s); using cached file", e)
    return pd.read_parquet(FUELS_PATH)


def daily_features(fuels: pd.DataFrame) -> pd.DataFrame:
    """Per kalenderdag: niveau en 7-daagse verandering. Index = dag (naive)."""
    f = fuels.copy()
    out = pd.DataFrame(index=f.index)
    out["ttf"] = f["ttf"]
    out["eua"] = f["eua"]
    out["gas_cost"] = f["ttf"] / 0.55 + f["eua"].fillna(0) * 0.37  # EUR/MWh marginale kosten gascentrale
    out["ttf_chg7"] = f["ttf"] - f["ttf"].shift(7)
    out["ttf_rel30"] = f["ttf"] / f["ttf"].rolling(30).mean()
    return out


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    df = load(refresh=True)
    print(daily_features(df).dropna().tail(10).round(2))
