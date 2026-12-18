"""Night-guard study: what Autopilot would have done on every night a Marketplace strategy held positions.

For each strategy on Delta's Algo Marketplace and each night (23:30 to 08:00 IST) one of its trades was open:
  1. rebuild the position at 23:30 from the trade's own fills (contracts per $1,000, scaled to AMOUNT_USD),
  2. rebuild that night's option prices from Delta's 5-minute mark candles (held legs plus nearby wings),
  3. run the same decision the app runs (model trained only on data before that night, then risk.assess),
  4. replay the real night to 08:00: unprotected vs with the recommended protection.
Strategies on coins without Delta options or a trained model (anything but BTC and ETH) are counted, not assessed.

Run on a machine that can reach Delta:  python -m scripts.night_study [amount_usd] [budget_pct]
Writes static/night_study.json.
"""
import json
import os
import math
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import numpy as np

from app import config, delta, model, replay, risk

IST = timezone(timedelta(hours=5, minutes=30))
AMOUNT_USD = float(sys.argv[1]) if len(sys.argv) > 1 else 1000.0     # ₹85,000 copied into the strategy
BUDGET_PCT = float(sys.argv[2]) if len(sys.argv) > 2 else 2.0        # overnight loss budget, % of the amount
BUDGET_USD = AMOUNT_USD * BUDGET_PCT / 100
SLEEP, WAKE = (23, 30), (8, 0)
COVERED = ("BTC", "ETH")
CV = {"BTC": 0.001, "ETH": 0.01}
WINGS = 5
# Strategies are picked automatically: those whose fills are mostly BTC/ETH options, where the
# night guard's answer is usually an option hedge. Override with ONLY="Name A,Name B".
ONLY = [n.strip() for n in os.environ.get("ONLY", "").split(",") if n.strip()]
MIN_OPTION_SHARE = float(os.environ.get("MIN_OPTION_SHARE", "0.5"))
OUT = os.environ.get("OUT", "night_study_options.json")


def _ts(s):
    return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()


def underlying_of(sym):
    parts = sym.split("-")
    return parts[1] if len(parts) == 4 else sym.replace("USD", "")


def nights_held(fills, now):
    """(arm, wake, legs at arm) for every night the trade was open from 23:30 for at least an hour."""
    t = sorted(((_ts(f["created_at"]), f) for f in fills if f.get("created_at")), key=lambda x: x[0])
    if not t:
        return []
    first, last = t[0][0], t[-1][0]
    net_end = {}
    for _, f in t:
        net_end[f["product_symbol"]] = net_end.get(f["product_symbol"], 0) + float(f["size"]) * (1 if f["side"] == "buy" else -1)
    closed = all(abs(v) < 1e-9 for v in net_end.values())
    end = last if closed else now
    out = []
    d = datetime.fromtimestamp(first, IST).date() - timedelta(days=1)
    while True:
        arm = datetime(d.year, d.month, d.day, *SLEEP, tzinfo=IST).timestamp()
        wake = (datetime(d.year, d.month, d.day, tzinfo=IST) + timedelta(days=1, hours=WAKE[0], minutes=WAKE[1])).timestamp()
        if arm > end or wake > now:
            break
        # held at bedtime, or opened during the night (before 06:00): assess from whichever is later
        start = max(arm, first + 300)
        if first < arm + 6.5 * 3600 and end > start + 3600:
            net = {}
            for ts, f in t:
                if ts <= start:
                    net[f["product_symbol"]] = net.get(f["product_symbol"], 0) + float(f["size"]) * (1 if f["side"] == "buy" else -1)
            legs = {k: v for k, v in net.items() if abs(v) > 1e-9}
            if legs:
                out.append((start, min(wake, end) if closed else wake, legs))
        d += timedelta(days=1)
    return out


_spot = {}
_train_lock = threading.Lock()


def predict(und, hours, at):
    """One model trains at a time, and only the last few days' models stay in memory (the server has 1 GB)."""
    with _train_lock:
        keep = int(at // 86400)
        for k in [k for k in model._models if abs(k - keep) > 4]:
            del model._models[k]
        return model.predict(und, hours, at=at)


def spot_path(und, arm, wake):
    key = (und, arm)
    if key not in _spot:
        _spot[key] = delta.candles(f"{und}USD", arm - 7200, wake + 300, "5m")
    return _spot[key]


def perp(und, spot):
    half = spot * 0.0002
    return {"symbol": f"{und}USD", "kind": "perp", "underlying": und, "strike": 0.0, "expiry": None,
            "contract_value": CV[und], "spot": spot, "mark": spot, "bid": spot - half, "ask": spot + half,
            "bid_size": 1e6, "ask_size": 1e6, "iv": 0.0}


def assess_night(und, arm, wake, legs_raw):
    sc = spot_path(und, arm, wake)
    before = sc[sc[:, 0] + 300 <= arm]
    if not len(before):
        return {"skip": "no price data"}
    spot = float(before[-1, 4])
    series, legs = {}, []
    scale = AMOUNT_USD / 1000.0
    expiries = []
    for sym, n in legs_raw.items():
        lots = int(round(n * scale))
        if not lots:
            continue
        if sym == f"{und}USD":
            ins = perp(und, spot)
            series[sym] = (ins, sc)
        else:
            kind = "call" if sym.startswith("C-") else "put"
            strike = float(sym.split("-")[2])
            exp = delta.parse_expiry(sym)
            o = replay._option(und, kind, strike, exp, arm, wake, spot)
            if not o:
                return {"skip": f"no mark data for {sym}"}
            ins = o[0]
            series[sym] = o
            expiries.append(exp)
        legs.append((ins, lots))
    if not legs:
        return {"skip": "position rounds to zero lots"}
    # wings: the held expiry if any, else the first daily expiry after wake-up (as the replay does)
    expiry = max(expiries) if expiries else (wake // 86400) * 86400 + 43200
    if expiry <= wake + 3600:
        expiry += 86400
    step = replay.STEP[und]
    shorts_c = [i["strike"] for i, l in legs if i["kind"] == "call" and l < 0]
    shorts_p = [i["strike"] for i, l in legs if i["kind"] == "put" and l < 0]
    call_anchor = max(shorts_c) if shorts_c else math.ceil(spot * 1.01 / step) * step
    put_anchor = min(shorts_p) if shorts_p else math.floor(spot * 0.99 / step) * step
    chain = {i["symbol"]: i for i, _ in legs}
    chain.setdefault(f"{und}USD", perp(und, spot))
    series.setdefault(f"{und}USD", (chain[f"{und}USD"], sc))
    for kind, anchor, sign in (("call", call_anchor, 1), ("put", put_anchor, -1)):
        for k in range(1, WINGS + 1):
            o = replay._option(und, kind, anchor + sign * k * step, expiry, arm, wake, spot)
            if o:
                chain[o[0]["symbol"]] = o[0]
                series[o[0]["symbol"]] = o
    pred = predict(und, (wake - arm) / 3600, arm)
    shock = pred["iv_shock_default"]
    res = risk.assess(legs, chain, pred, shock, arm, wake, BUDGET_USD)

    # replay the real night on 5-minute marks
    times = sc[(sc[:, 0] >= arm - 300) & (sc[:, 0] + 300 <= wake), 0]
    if not len(times):
        return {"skip": "no 5-minute prices for the night"}

    def path(sym):
        c = series[sym][1]
        return np.interp(times, c[:, 0], c[:, 4])

    cv = CV[und]
    naked = sum(l * cv * (path(i["symbol"]) - i["mark"]) for i, l in legs)
    px = path(f"{und}USD")
    kind = res["action"]
    if kind == "HEDGE":
        kind = "NIGHT_PLAN" if res.get("recommend") == "NIGHT_PLAN" else "OPTION_HEDGE"
    protected, orders, lots_traded = naked, 0, 0
    if kind == "OPTION_HEDGE" and res["hedge"]:
        add = 0.0
        for leg in res["hedge"]["legs"]:
            ins = chain[leg["symbol"]]
            add = add + leg["lots"] * cv * (path(leg["symbol"]) - risk.half_spread(ins) - ins["ask"]) - leg["fees_usd"]
            orders += 2
            lots_traded += 2 * leg["lots"]
        protected = naked + add
    elif kind == "NIGHT_PLAN" and res["night_plan"]:
        add = np.zeros_like(px)
        for leg in res["night_plan"]["legs"]:
            side = 1 if leg["side"] == "buy" else -1
            trig = leg["stop_price"]
            hit = (px >= trig) if side > 0 else (px <= trig)
            orders += 1
            if hit.any():
                j = int(np.argmax(hit))
                fill = trig * (1 + side * risk.STOP_SLIP)
                fee = risk.PERP_FEE_RATE * fill * cv * leg["lots"]
                leg_pnl = np.where(np.arange(len(px)) >= j, side * leg["lots"] * cv * (px - fill) - fee, 0.0)
                add = add + leg_pnl
                lots_traded += leg["lots"]
        protected = naked + add
    elif kind == "RESIZE" and res["resize"]:
        frac = (res["resize"].get("close_pct") or 0) / 100
        protected = naked * (1 - frac)
        orders = len(legs)
        lots_traded = int(sum(abs(l) for _, l in legs) * frac)
    return {"arm": arm, "und": und, "spot": spot, "action": kind,
            "predicted_worst_usd": res["worst_usd"], "budget_usd": BUDGET_USD,
            "naked_min_usd": float(np.min(naked)), "naked_end_usd": float(naked[-1]),
            "protected_min_usd": float(np.min(protected)), "protected_end_usd": float(protected[-1]),
            "orders": orders, "lots": lots_traded,
            "move_up": float(px.max() / spot - 1), "move_down": float(1 - px.min() / spot)}


def run():
    now = time.time()
    strategies = [s for s in delta._get("/v2/strategies") if not ONLY or s["name"] in ONLY]
    out = {"amount_usd": AMOUNT_USD, "budget_usd": BUDGET_USD, "budget_pct": BUDGET_PCT,
           "window": "23:30 (or when a trade opens during the night) to 08:00 IST", "generated": now, "strategies": []}

    def trades(s):
        return s, delta._get("/v2/strategies/trades", {"strategy_id": s["id"]})

    def option_share(rows):
        fills = [f for r in rows for f in (r.get("fills") or [])]
        if not fills:
            return 0.0
        opt = [f for f in fills if f["product_symbol"][:2] in ("C-", "P-") and underlying_of(f["product_symbol"]) in COVERED]
        return len(opt) / len(fills)

    with ThreadPoolExecutor(4) as ex:
        loaded = list(ex.map(trades, strategies))
    print("Option share of fills (BTC/ETH options):", flush=True)
    for s, rows in sorted(loaded, key=lambda x: -option_share(x[1])):
        print(f"  {option_share(rows):5.0%}  {s['name']}", flush=True)
    if not ONLY:
        loaded = [(s, rows) for s, rows in loaded if option_share(rows) >= MIN_OPTION_SHARE]
    print("Studying:", ", ".join(s["name"] for s, _ in loaded), flush=True)
    for s, rows in loaded:
        merged, coins = {}, set()
        for r in rows:
            for arm, wake, legs in nights_held(r.get("fills") or [], now):
                by_und = {}
                for sym, n in legs.items():
                    by_und.setdefault(underlying_of(sym), {})[sym] = n
                for und, lg in by_und.items():
                    coins.add(und)
                    # trades open on the same night form one position
                    m = merged.setdefault((arm, und), [wake, {}])
                    m[0] = max(m[0], wake)
                    for sym, n in lg.items():
                        m[1][sym] = m[1].get(sym, 0) + n
        nights = [(arm, w, und, {k: v for k, v in lg.items() if abs(v) > 1e-9}) for (arm, und), (w, lg) in merged.items()]
        entry = {"id": s["id"], "name": s["name"], "option_share": option_share(rows), "coins": sorted(coins), "nights_held": len(nights), "nights": []}
        def one(night):
            arm, wake, und, lg = night
            if und not in COVERED:
                return {"arm": arm, "und": und, "action": "NOT_COVERED"}
            try:
                return assess_night(und, arm, wake, lg)
            except Exception as e:  # keep going; record why
                return {"arm": arm, "und": und, "skip": str(e)[:160]}

        jobs = [n for n in sorted(nights, key=lambda x: x[0]) if n[3]]
        with ThreadPoolExecutor(4) as ex:  # most of the time is waiting for Delta's API
            entry["nights"] = list(ex.map(one, jobs))
        out["strategies"].append(entry)
        print(f"{s['name']}: {len(nights)} nights", flush=True)
        (config.DATA_DIR.parent / "static" / OUT).write_text(json.dumps(out))
    return out


def summary(out):
    print(f"\nBudget {out['budget_pct']:g}% of ${out['amount_usd']:g}", flush=True)
    print(f"{'Strategy':34} {'nights':>6} {'hedge':>6} {'plan':>5} {'resize':>6} {'pause':>5} {'none':>5} {'hedge % of actions':>19}")
    for e in out["strategies"]:
        c = {}
        for n in e["nights"]:
            c[n.get("action", "SKIP")] = c.get(n.get("action", "SKIP"), 0) + 1
        acts = sum(c.get(k, 0) for k in ("OPTION_HEDGE", "NIGHT_PLAN", "RESIZE", "PAUSE"))
        pct = f"{c.get('OPTION_HEDGE', 0) / acts:.0%}" if acts else "-"
        print(f"{e['name'][:34]:34} {len(e['nights']):6} {c.get('OPTION_HEDGE', 0):6} {c.get('NIGHT_PLAN', 0):5} "
              f"{c.get('RESIZE', 0):6} {c.get('PAUSE', 0):5} {c.get('NO_ACTION', 0):5} {pct:>19}  skipped {c.get('SKIP', 0)}")


if __name__ == "__main__":
    summary(run())
    print("done", flush=True)
