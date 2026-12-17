"""Overnight-move model.

Question it answers: "from now until I wake up, how far could the price run up, and how far
could it fall?"  Two quantile gradient-boosting models (up excursion, down excursion) trained
on Delta's hourly candles, then conformally calibrated on a later, unseen slice.
Targets are divided by recent volatility x sqrt(hours), so BTC and ETH share one model.
"""
import json
import logging
import time
from datetime import datetime, timezone

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

from . import config, delta

log = logging.getLogger("model")
HISTORY_START = int(datetime(2024, 5, 1, tzinfo=timezone.utc).timestamp())
HORIZONS = (2, 4, 6, 8, 10, 12, 16, 24)
LEVEL = 0.95
FEATURES = ["volatility (24h)", "vol vs 7-day", "intraday range", "24h trend", "last 4h move",
            "funding rate", "hours away", "hour of day (sin)", "hour of day (cos)",
            "weekend share", "asset"]
_history: dict = {}
_models: dict = {}


def _us_dst(y, m, d):
    """US daylight saving: second Sunday of March to first Sunday of November."""
    def nth_sunday(month, n):
        first = datetime(y, month, 1)
        return 1 + (6 - first.weekday()) % 7 + 7 * (n - 1)
    return (m, d) >= (3, nth_sunday(3, 2)) and (m, d) < (11, nth_sunday(11, 1))


def events():
    """US releases in UTC. Set in New York time (CPI 08:30, FOMC 14:00), so they shift an hour with DST."""
    raw = json.loads((config.DATA_DIR / "events.json").read_text())
    out = []
    for name, (hh, mm) in (("FOMC", (19, 0)), ("CPI", (13, 30))):
        for d in raw.get(name, []):
            y, m, dd = map(int, d.split("-"))
            shift = 1 if _us_dst(y, m, dd) else 0
            out.append((datetime(y, m, dd, hh - shift, mm, tzinfo=timezone.utc).timestamp(), name))
    return sorted(out)


def events_between(start, end):
    return [{"time": t, "name": n} for t, n in events() if start <= t <= end]


def history(underlying, refresh=True):
    """Hourly candles + funding rate, cached on disk and topped up from the API."""
    cached = _history.get(underlying)
    if cached and (not refresh or time.time() - cached[0] < 600):
        return cached[1]
    path = config.DATA_DIR / f"candles_{underlying}.npz"
    old = np.load(path) if path.exists() else None
    now = int(time.time())
    out = {}
    for name, symbol in (("px", f"{underlying}USD"), ("fund", f"FUNDING:{underlying}USD")):
        have = old[name] if old is not None else np.empty((0, 5))
        since = int(have[-1, 0]) if len(have) else HISTORY_START
        try:
            new = delta.candles(symbol, since, now)
        except delta.DeltaError as e:
            if not len(have):
                raise
            log.warning("using cached %s: %s", symbol, e)
            new = np.empty((0, 5))
        merged = {r[0]: r for r in np.vstack([have, new])}
        out[name] = np.array([merged[k] for k in sorted(merged)])
    np.savez_compressed(path, **out)
    _history[underlying] = (time.time(), out)
    return out


def _series(underlying, hist):
    """Per-hour arrays used to build features. Row i only uses data up to candle i's close."""
    px, fund = hist["px"], hist["fund"]
    t = px[:, 0] + 3600  # candle close time
    close, high, low = px[:, 4], px[:, 2], px[:, 3]
    ret = np.zeros(len(close))
    ret[1:] = np.diff(np.log(close))

    def rolling_mean(x, n):
        c = np.concatenate([[0.0], np.cumsum(x)])
        idx = np.arange(1, len(x) + 1)
        lo = np.maximum(idx - n, 0)
        return (c[idx] - c[lo]) / (idx - lo)

    rv24 = np.sqrt(rolling_mean(ret ** 2, 24)) + 1e-5
    rv168 = np.sqrt(rolling_mean(ret ** 2, 168)) + 1e-5
    park = np.sqrt(rolling_mean(np.log(np.maximum(high, low) / low) ** 2, 24) / (4 * np.log(2))) + 1e-5
    trend = rolling_mean(ret, 24) * 24 / (rv24 * np.sqrt(24))
    move4 = np.abs(rolling_mean(ret, 4) * 4) / (rv24 * 2)
    f = np.interp(px[:, 0], fund[:, 0], fund[:, 4]) if len(fund) else np.zeros(len(px))
    sigma = 0.6 * rv24 + 0.4 * rv168  # blended hourly volatility used for scaling
    return {"t": t, "close": close, "high": high, "low": low, "ret": ret, "sigma": sigma,
            "rv24": rv24, "base": np.column_stack(
                [np.log(rv24), rv24 / rv168, park / rv24, trend, move4, f]),
            "asset": float(underlying == "ETH")}


def _features(s, idx, h):
    hour = (s["t"][idx] % 86400) / 3600
    offs = np.arange(0, h) * 3600
    days = ((s["t"][idx][:, None] + offs) // 86400 + 4) % 7  # 0 = Sunday
    weekend = np.isin(days, (0, 6)).mean(axis=1)
    return np.column_stack([
        s["base"][idx], np.full(len(idx), np.log(h)), np.sin(2 * np.pi * hour / 24),
        np.cos(2 * np.pi * hour / 24), weekend, np.full(len(idx), s["asset"])])


def _dataset(cutoff):
    X, up, dn, when, scale, ev, rvr = [], [], [], [], [], [], []
    ev_times = events()
    for und in config.UNDERLYINGS:
        s = _series(und, history(und, refresh=False))
        n = len(s["t"])
        for h in HORIZONS:
            idx = np.arange(168, n - h, 3)
            idx = idx[s["t"][idx] + h * 3600 <= cutoff]
            if not len(idx):
                continue
            future = idx[:, None] + np.arange(1, h + 1)
            c = s["close"][idx]
            sig = s["sigma"][idx] * np.sqrt(h)
            X.append(_features(s, idx, h))
            up.append(np.maximum(s["high"][future].max(axis=1) / c - 1, 0) / sig)
            dn.append(np.maximum(1 - s["low"][future].min(axis=1) / c, 0) / sig)
            when.append(s["t"][idx])
            scale.append(sig)
            rvr.append(np.sqrt((s["ret"][future] ** 2).mean(axis=1)) / s["rv24"][idx])
            flags = np.zeros((len(idx), 2), bool)
            for et, name in ev_times:
                inside = (s["t"][idx] <= et) & (s["t"][idx] + h * 3600 > et)
                flags[:, 0 if name == "FOMC" else 1] |= inside
            ev.append(flags)
    cat = np.concatenate
    return cat(X), cat(up), cat(dn), cat(when), cat(scale), cat(ev), cat(rvr)


def _pinball(y, p, q=LEVEL):
    d = y - p
    return float(np.mean(np.maximum(q * d, (q - 1) * d)))


def train(cutoff=None):
    """Train on data before `cutoff` (walk-forward safe). Cached per calendar day."""
    cutoff = cutoff or time.time()
    key = int(cutoff // 86400)
    if key in _models:
        return _models[key]
    started = time.time()
    X, up, dn, when, scale, ev, rvr = _dataset(cutoff)
    if len(X) < 5000:
        raise ValueError("Not enough history before that date (need data from mid-2024 on)")
    t1, t2 = np.quantile(when, [0.70, 0.85])
    tr, cal, test = when < t1, (when >= t1 + 86400) & (when < t2), when >= t2 + 86400
    m = {"sides": {}, "cutoff": cutoff}
    report = {}
    for side, y in (("up", up), ("down", dn)):
        model = HistGradientBoostingRegressor(
            loss="quantile", quantile=LEVEL, max_depth=3, learning_rate=0.05, max_iter=150,
            min_samples_leaf=300, l2_regularization=1.0, random_state=7)
        model.fit(X[tr], y[tr])
        # conformal step: shift predictions so that LEVEL of calibration nights are covered
        offset = float(np.quantile(y[cal] - model.predict(X[cal]), LEVEL))
        pred = model.predict(X[test]) + offset
        base = np.full(test.sum(), np.quantile(y[tr | cal], LEVEL))
        report[side] = {
            "coverage": float(np.mean(y[test] <= pred)),
            "baseline_coverage": float(np.mean(y[test] <= base)),
            "avg_move_pct": float(np.mean(pred * scale[test]) * 100),
            "baseline_avg_move_pct": float(np.mean(base * scale[test]) * 100),
            "pinball": _pinball(y[test], pred),
            "baseline_pinball": _pinball(y[test], base),
        }
        m["sides"][side] = (model, offset)
    either = np.maximum(up, dn)
    plain = either[~ev.any(axis=1)].mean()
    m["event_multiplier"] = {
        name: float(np.clip(either[ev[:, i]].mean() / plain, 1.0, 2.0)) if ev[:, i].sum() > 50 else 1.0
        for i, name in enumerate(("FOMC", "CPI"))}
    m["iv_shock"] = float(np.clip(np.quantile(rvr[X[:, 6] >= np.log(6)], 0.90) - 1, 0.05, 0.5))
    m["vol_range"] = (float(np.quantile(X[:, 0], 0.005)), float(np.quantile(X[:, 0], 0.995)))
    m["report"] = {"target_coverage": LEVEL, "test_from": float(t2), "test_to": float(when.max()),
                   "train_rows": int(tr.sum()), "test_rows": int(test.sum()),
                   "seconds": round(time.time() - started, 1), **report}
    _models[key] = m
    log.info("model trained in %.1fs (up cov %.3f, down cov %.3f)", time.time() - started,
             report["up"]["coverage"], report["down"]["coverage"])
    return m


def predict(underlying, hours, at=None, force_events=()):
    """Plausible (95%) up and down move from time `at` over `hours`, as fractions of spot."""
    at = at or time.time()
    live = at > time.time() - 3600
    m = train(None if live else at)
    hist = history(underlying, refresh=live)
    s = _series(underlying, hist)
    i = int(np.searchsorted(s["t"], at, side="right")) - 1
    if i < 168:
        raise ValueError("Not enough history before that time")
    h = int(np.clip(round(hours), 1, 24))
    x = _features(s, np.array([i]), h)
    sig = float(s["sigma"][i] * np.sqrt(max(hours, 0.25)))
    found = events_between(at, at + hours * 3600)
    names = {e["name"] for e in found} | set(force_events)
    mult = max([m["event_multiplier"].get(n, 1.0) for n in names], default=1.0)
    out = {}
    for side, (model, offset) in m["sides"].items():
        out[side] = max(float(model.predict(x)[0]) + offset, 0.3) * sig * mult

    # which inputs matter right now: swap each for its typical value and see the change
    typical = np.array([np.log(0.005), 1.0, 1.0, 0.0, 0.5, 0.0, np.log(8), 0.0, 1.0, 0.28, s["asset"]])
    drivers = []
    for j in (0, 1, 2, 3, 4, 5, 9):
        alt = x.copy()
        alt[0, j] = typical[j]
        diff = sum(float(mod.predict(x)[0] - mod.predict(alt)[0]) for mod, _ in m["sides"].values()) / 2
        drivers.append({"name": FEATURES[j], "effect": round(diff * sig * mult * 100, 3)})
    drivers.sort(key=lambda d: -abs(d["effect"]))

    unsure = []
    lo, hi = m["vol_range"]
    if not lo <= x[0, 0] <= hi:
        unsure.append("current volatility is outside what the model has seen")
    if at - s["t"][i] > 3 * 3600:
        unsure.append("price data is more than 3 hours old")
    return {"up": out["up"], "down": out["down"], "events": found, "forced_events": list(force_events),
            "event_multiplier": mult, "iv_shock_default": m["iv_shock"], "drivers": drivers[:3],
            "unsure": unsure, "annual_vol": float(s["rv24"][i] * np.sqrt(24 * 365))}
