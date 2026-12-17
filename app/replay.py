"""Replay a past night on real Delta mark prices, and backtest 'which nights to hedge'."""
import math
from datetime import datetime, timedelta, timezone

import numpy as np

from . import delta, model, risk

IST = timezone(timedelta(hours=5, minutes=30))
STEP = {"BTC": 200, "ETH": 20}
CV = {"BTC": 0.001, "ETH": 0.01}


def ist_ts(date, hhmm):
    return datetime.strptime(f"{date} {hhmm}", "%Y-%m-%d %H:%M").replace(tzinfo=IST).timestamp()


def implied_vol(price, spot, strike, t, kind):
    lo, hi = 0.05, 5.0
    for _ in range(50):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if float(risk.bs(spot, strike, t, mid, kind)) < price else (lo, mid)
    return (lo + hi) / 2


def _option(und, kind, strike, expiry, arm, wake, spot):
    """Real 5-minute mark candles for one (possibly expired) option, or None."""
    d = datetime.fromtimestamp(expiry, timezone.utc).strftime("%d%m%y")
    sym = f"{'C' if kind == 'call' else 'P'}-{und}-{int(strike)}-{d}"
    c = delta.candles(f"MARK:{sym}", arm - 3600, wake + 300, "5m")
    before = c[c[:, 0] + 300 <= arm] if len(c) else c
    if not len(before):
        return None
    mark = float(before[-1, 4])
    iv = implied_vol(mark, spot, strike, (expiry - arm) / risk.YEAR, kind)
    spread = max(mark * 0.03, 0.05)  # historical books are not published: assume 3% each side
    ins = {"symbol": sym, "kind": kind, "underlying": und, "strike": float(strike), "expiry": expiry,
           "contract_value": CV[und], "spot": spot, "mark": mark, "bid": max(mark - spread, 0.01),
           "ask": mark + spread, "bid_size": 1e6, "ask_size": 1e6, "iv": iv}
    return ins, c


def night(und, date, sleep, wake_at, budget_usd, call_strike, put_strike, lots, iv_shock=None):
    arm = ist_ts(date, sleep)
    nxt = (datetime.strptime(date, "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")
    wake = ist_ts(nxt, wake_at) if wake_at <= sleep else ist_ts(date, wake_at)
    if wake > datetime.now(timezone.utc).timestamp():
        raise ValueError("Pick a night that has already finished")
    if not 3600 <= wake - arm <= 24 * 3600:
        raise ValueError("Sleep-to-wake must be between 1 and 24 hours")
    spot_c = delta.candles(f"{und}USD", arm - 7200, wake + 300, "5m")
    if not len(spot_c):
        raise ValueError("Delta has no price data for that night")
    spot = float(spot_c[spot_c[:, 0] + 300 <= arm][-1, 4])
    # first daily expiry (12:00 UTC) after wake-up
    expiry = (wake // 86400) * 86400 + 43200
    if expiry <= wake + 3600:
        expiry += 86400

    step = STEP[und]
    call_strike = call_strike or math.ceil(spot * 1.025 / step) * step
    put_strike = put_strike or math.floor(spot * 0.975 / step) * step
    position = []
    for kind, strike in (("call", call_strike), ("put", put_strike)):
        o = _option(und, kind, strike, expiry, arm, wake, spot)
        if not o:
            raise ValueError(f"Delta has no {und} {int(strike)} {kind} for that expiry. Try another strike.")
        position.append((o, -abs(lots)))

    wings = {}
    for kind, anchor, sign in (("call", call_strike, 1), ("put", put_strike, -1)):
        for k in range(1, 7):
            o = _option(und, kind, anchor + sign * k * step, expiry, arm, wake, spot)
            if o:
                wings[o[0]["symbol"]] = o

    pred = model.predict(und, (wake - arm) / 3600, at=arm)
    shock = iv_shock if iv_shock is not None else pred["iv_shock_default"]
    legs = [(o[0], l) for o, l in position]
    chain = {o[0]["symbol"]: o[0] for o, _ in position} | {s: o[0] for s, o in wings.items()}
    result = risk.assess(legs, chain, pred, shock, arm, wake, budget_usd)

    times = spot_c[(spot_c[:, 0] >= arm - 300) & (spot_c[:, 0] + 300 <= wake), 0]
    series = {**wings, **{o[0]["symbol"]: o for o, _ in position}}

    def marks(sym):
        c = series[sym][1]
        return np.interp(times, c[:, 0], c[:, 4])

    naked = sum(l * CV[und] * (marks(o[0]["symbol"]) - o[0]["mark"]) for o, l in position)
    hedged, hedge_pnl = None, 0.0
    if result["action"] != "NO_ACTION" and result["hedge"]:
        add = 0.0
        for leg in result["hedge"]["legs"]:
            ins = series[leg["symbol"]][0]
            exit_px = marks(leg["symbol"]) - risk.half_spread(ins)
            add = add + leg["lots"] * CV[und] * (exit_px - ins["ask"]) - leg["fees_usd"]
        hedged = naked + add
        hedge_pnl = float(add[-1])

    px = np.interp(times, spot_c[:, 0], spot_c[:, 4])
    return {
        "underlying": und, "arm": arm, "wake": wake, "expiry": expiry, "spot": spot,
        "prediction": pred, "assessment": result,
        "position": [{"symbol": o[0]["symbol"], "lots": l, "mark_then": o[0]["mark"],
                      "mark_wake": float(marks(o[0]["symbol"])[-1])} for o, l in position],
        "actual": {"up": float(px.max() / spot - 1), "down": float(1 - px.min() / spot),
                   "close": float(px[-1] / spot - 1)},
        "times": times.tolist(), "naked": naked.tolist(),
        "hedged": hedged.tolist() if hedged is not None else None, "hedge_pnl_usd": hedge_pnl,
    }


def backtest(und, nights, otm, budget_usd, lots):
    """Short strangle every night, four hedging policies. Prices are Black-Scholes on trailing
    volatility (synthetic), moves are real Delta candles, model is trained before the window."""
    now = datetime.now(IST)
    first = (now - timedelta(days=nights + 1)).date()
    start = ist_ts(first.isoformat(), "23:30")
    m = model.train(start)
    s = model._series(und, model.history(und))
    cv, shock = CV[und], m["iv_shock"]
    daily = {k: [] for k in ("Never hedge", "Hedge every night", "Autopilot (model picks)",
                             "Perfect foresight (ceiling)")}
    dates, hedged_count = [], {k: 0 for k in daily}
    for d in range(nights):
        arm = start + d * 86400
        wake = arm + 8.5 * 3600
        i = int(np.searchsorted(s["t"], arm, side="right")) - 1
        j = int(np.searchsorted(s["t"], wake, side="right")) - 1
        if i < 168 or j <= i or s["t"][j] < wake - 7200:
            continue
        spot = float(s["close"][i])
        iv = float(s["sigma"][i] * math.sqrt(24 * 365)) * 1.15  # options usually trade above realised
        expiry = arm + 18 * 3600
        pred = model.predict(und, 8.5, at=arm) if d == 0 else _predict_fast(m, s, i, arm, 8.5)
        short = [({"kind": k, "strike": spot * (1 + sgn * otm), "expiry": expiry, "iv": iv,
                   "contract_value": cv}, -lots) for k, sgn in (("call", 1), ("put", -1))]
        wing = [({**ins, "strike": spot * (1 + sgn * (otm + 0.015))}, lots)
                for (ins, _), sgn in zip(short, (1, -1))]
        predicted = risk.worst_loss(risk.book_pnl(
            short, risk.grid(spot, pred["up"], pred["down"], shock, arm, wake), spot, arm))

        def pnl_at(legs, price, t):
            return sum(l * cv * (float(risk.value(ins, price, 0.0, t)) - risk.value_now(ins, spot, arm))
                       for ins, l in legs)

        hi = float(s["high"][i + 1:j + 1].max())
        lo = float(s["low"][i + 1:j + 1].min())
        worst_real = -min(pnl_at(short, hi, wake), pnl_at(short, lo, wake))
        end = float(s["close"][j])
        naked = pnl_at(short, end, wake)
        wing_cost = sum(l * cv * risk.value_now(ins, spot, arm) * 0.05 + risk.fee(ins, spot, 1e9) * l
                        for ins, l in wing)
        with_wing = naked + pnl_at(wing, end, wake) - wing_cost
        flags = {"Never hedge": False, "Hedge every night": True,
                 "Autopilot (model picks)": predicted > budget_usd,
                 "Perfect foresight (ceiling)": worst_real > budget_usd and with_wing > naked}
        for k, f in flags.items():
            daily[k].append(with_wing if f else naked)
            hedged_count[k] += int(f)
        dates.append(arm)

    def drawdown(eq):
        return float((np.maximum.accumulate(np.maximum(eq, 0), axis=-1) - eq).max(axis=-1).mean()) if eq.size else 0.0

    rows = []
    for k, v in daily.items():
        eq = np.cumsum(v)
        rows.append({"policy": k, "total_usd": float(eq[-1]) if len(eq) else 0.0,
                     "max_drawdown_usd": drawdown(eq), "worst_night_usd": float(min(v, default=0)),
                     "nights_hedged": hedged_count[k], "equity": eq.tolist()})

    # Skill check: hedge as many nights as Autopilot did, but chosen at random (average of 500 draws)
    n, take = len(dates), hedged_count["Autopilot (model picks)"]
    naked, winged = np.array(daily["Never hedge"]), np.array(daily["Hedge every night"])
    rng = np.random.default_rng(7)
    picks = rng.random((500, n)).argsort(axis=1) < take
    draws = np.where(picks, winged, naked)
    eq = np.cumsum(draws, axis=1)
    rows.insert(3, {"policy": "Random nights (same count)", "total_usd": float(eq[:, -1].mean()) if n else 0.0,
                    "max_drawdown_usd": drawdown(eq), "worst_night_usd": float(draws.min(axis=1).mean()) if n else 0.0,
                    "nights_hedged": take, "equity": eq.mean(axis=0).tolist()})
    return {"nights": n, "dates": dates, "rows": rows}


def _predict_fast(m, s, i, at, hours):
    x = model._features(s, np.array([i]), int(round(hours)))
    sig = float(s["sigma"][i] * math.sqrt(hours))
    names = {e["name"] for e in model.events_between(at, at + hours * 3600)}
    mult = max([m["event_multiplier"].get(n, 1.0) for n in names], default=1.0)
    return {side: max(float(mod.predict(x)[0]) + off, 0.3) * sig * mult
            for side, (mod, off) in m["sides"].items()}
