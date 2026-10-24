"""Model training and forecasting.

One HistGradientBoosting regressor per horizon k = 1..7 (days after the anchor
day), trained with exponential recency weighting. Direct multi-horizon models
avoid error accumulation from recursive forecasting and make the horizon
behaviour explicit and measurable.
"""
from __future__ import annotations

import datetime as dt
import logging
from dataclasses import dataclass, field

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from .features import build_matrix

log = logging.getLogger(__name__)
HORIZONS = range(1, 8)


@dataclass
class TrainConfig:
    half_life_days: float = 365.0      # recency weighting
    learning_rate: float = 0.05
    max_iter: int = 800
    max_leaf_nodes: int = 63
    min_samples_leaf: int = 40
    l2: float = 1.0
    loss: str = "absolute_error"       # MAE objective matches how we are judged
    holdout_frac: float = 0.2
    train_start: str = "2018-01-01"    # earlier years add little and hurt with recency weighting anyway
    anchor_context: bool = True        # anchor-day weather context (-5% MAE on day +1)
    use_fundamentals: bool = False     # ENTSO-E load/wind/solar as features: measured no gain, kept for experiments
    use_fuels: bool = False            # TTF gas + EUA CO2 level on the anchor day (fuels.py)


@dataclass
class ForecastModel:
    cfg: TrainConfig = field(default_factory=TrainConfig)
    models: dict[int, HistGradientBoostingRegressor] = field(default_factory=dict)
    feature_names: list[str] = field(default_factory=list)
    holdout_mae: dict[int, float] = field(default_factory=dict)
    fundamentals: pd.DataFrame | None = None
    fuels: pd.DataFrame | None = None  # daily_features() frame

    def _fund(self) -> pd.DataFrame | None:
        return self.fundamentals if self.cfg.use_fundamentals else None

    def _fuels(self) -> pd.DataFrame | None:
        return self.fuels if self.cfg.use_fuels else None

    def _weights(self, index: pd.DatetimeIndex, end: pd.Timestamp) -> np.ndarray:
        age = (end - index).days.values
        return 0.5 ** (age / self.cfg.half_life_days)

    def fit(self, prices: pd.Series, weather: pd.DataFrame, end: pd.Timestamp | None = None, horizons=HORIZONS,
            evaluate: bool = True) -> "ForecastModel":
        """Fit on all rows whose target hour is <= end (default: last known price)."""
        end = end or prices.index.max()
        for k in horizons:
            X, y = build_matrix(prices, weather, k, fundamentals=self._fund(), anchor_context=self.cfg.anchor_context, fuels=self._fuels())
            mask = (X.index >= pd.Timestamp(self.cfg.train_start, tz="UTC")) & (X.index <= end) & y.notna()
            X, y = X[mask], y[mask]
            X = X.dropna(thresh=int(0.8 * X.shape[1]))
            y = y[X.index]
            self.feature_names = list(X.columns)
            w = self._weights(X.index, end)
            est = lambda: HistGradientBoostingRegressor(  # noqa: E731
                loss=self.cfg.loss, learning_rate=self.cfg.learning_rate, max_iter=self.cfg.max_iter,
                max_leaf_nodes=self.cfg.max_leaf_nodes, min_samples_leaf=self.cfg.min_samples_leaf,
                l2_regularization=self.cfg.l2, early_stopping=False, random_state=42)
            if evaluate:
                split = int(len(X) * (1 - self.cfg.holdout_frac))
                m = est().fit(X.iloc[:split], y.iloc[:split], sample_weight=w[:split])
                self.holdout_mae[k] = float(np.mean(np.abs(m.predict(X.iloc[split:]) - y.iloc[split:])))
                log.info("horizon %d: holdout MAE %.4f EUR/kWh (n=%d)", k, self.holdout_mae[k], len(X))
            self.models[k] = est().fit(X, y, sample_weight=w)
        return self

    def predict(self, prices: pd.Series, weather: pd.DataFrame, anchor_day: pd.Timestamp, k: int) -> pd.Series:
        """Predict the 24 local hours of anchor_day + k days."""
        index = local_day_index(pd.Timestamp(anchor_day) + pd.Timedelta(days=k))
        X, _ = build_matrix(prices, weather, k, index=index, fundamentals=self._fund(), anchor_context=self.cfg.anchor_context, fuels=self._fuels())
        X = X[self.feature_names]
        return pd.Series(self.models[k].predict(X), index=index, name="forecast")

    def forecast_week(self, prices: pd.Series, weather: pd.DataFrame, anchor_day: pd.Timestamp) -> pd.DataFrame:
        parts = []
        for k in HORIZONS:
            s = self.predict(prices, weather, anchor_day, k)
            parts.append(pd.DataFrame({"forecast": s, "horizon": k}))
        return pd.concat(parts)


def local_day_index(day: pd.Timestamp) -> pd.DatetimeIndex:
    """All hours of one Amsterdam calendar day, in UTC: 23, 24 or 25 of them (D27, klokwissel).

    The end is midnight of the next local day, not start + 24 h: on 25 Oct 2026 the day has 25 hours,
    and start + 24 h dropped 23:00; on 28 Mar 2027 it has 23 and start + 24 h took 00:00 of the next day.
    """
    day = pd.Timestamp(day).tz_localize(None).normalize()
    start = day.tz_localize("Europe/Amsterdam")
    end = (day + pd.Timedelta(days=1)).tz_localize("Europe/Amsterdam")
    return pd.date_range(start, end, freq="1h", inclusive="left").tz_convert("UTC")


def last_full_day(prices: pd.Series) -> pd.Timestamp:
    """Last local calendar day for which all 24 hours are known."""
    local = prices.index.tz_convert("Europe/Amsterdam")
    counts = pd.Series(1, index=local).groupby(local.normalize()).sum()
    full = counts[counts >= 23]
    return full.index.max().tz_localize(None)
