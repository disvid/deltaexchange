"""Reprice every leg over a price x IV-shock grid, then pick the action.

Decision ladder: NO_ACTION -> HEDGE (cheapest defined-risk wings that fit the budget)
-> RESIZE (reduce-only) -> PAUSE new entries (also whenever the model is unsure).
All money inside this module is USD; conversion to rupees happens at the edges.
"""
import math

import numpy as np

YEAR = 365 * 86400
FEE_RATE = 0.0001       # taker fee on notional (Delta India product data)
FEE_CAP = 0.035         # options: fee capped at 3.5% of premium
PERP_FEE_RATE = 0.0005
MAX_SPREAD = 0.35       # skip strikes whose bid-ask is wider than this share of mid


def bs(spot, strike, t_years, iv, kind):
    """Black-Scholes, zero rate. Works on numpy arrays of spot and iv."""
    spot = np.asarray(spot, dtype=float)
    iv = np.maximum(np.asarray(iv, dtype=float), 0.01)
    if t_years <= 1e-7:
        return np.maximum(spot - strike, 0) if kind == "call" else np.maximum(strike - spot, 0)
    v = iv * math.sqrt(t_years)
    d1 = (np.log(spot / strike) + 0.5 * v * v) / v
    d2 = d1 - v
    n = lambda x: 0.5 * (1 + _erf(x / math.sqrt(2)))
    call = spot * n(d1) - strike * n(d2)
    return call if kind == "call" else call - spot + strike


def _erf(x):
    s = np.sign(x)
    a = np.abs(x)
    t = 1 / (1 + 0.3275911 * a)
    y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t
             + 0.254829592) * t * np.exp(-a * a)
    return s * y


def grid(spot, up, down, iv_shock, now, wake):
    """Scenarios: price moves across the model band, IV up/flat/down, halfway and at wake."""
    moves = np.unique(np.concatenate([np.linspace(-down, up, 41), [0.0]]))
    shocks = (-iv_shock / 2, 0.0, iv_shock)
    times = (now + (wake - now) / 2, wake)
    m, s = np.meshgrid(moves, shocks, indexing="ij")
    return {"moves": moves, "spot": spot * (1 + m), "shock": s, "times": times}


def value(ins, g_spot, shock, t):
    if ins["kind"] == "perp":
        return g_spot
    return bs(g_spot, ins["strike"], max(ins["expiry"] - t, 0) / YEAR, ins["iv"] * (1 + shock),
              ins["kind"])


def value_now(ins, spot, now):
    if ins["kind"] == "perp":
        return spot
    return float(bs(spot, ins["strike"], max(ins["expiry"] - now, 0) / YEAR, ins["iv"], ins["kind"]))


def unit_pnl(ins, g, spot, now):
    """PnL of ONE long lot on every scenario, shape (times, moves, shocks)."""
    v0 = value_now(ins, spot, now)
    return np.stack([(value(ins, g["spot"], g["shock"], t) - v0) * ins["contract_value"]
                     for t in g["times"]])


def fee(ins, spot, price):
    cv = ins["contract_value"]
    if ins["kind"] == "perp":
        return PERP_FEE_RATE * spot * cv
    return min(FEE_RATE * spot, FEE_CAP * price) * cv


def half_spread(ins):
    if ins["ask"] > ins["bid"] > 0:
        return (ins["ask"] - ins["bid"]) / 2
    return 0.03 * ins["mark"]


def book_pnl(legs, g, spot, now):
    total = np.zeros((len(g["times"]), *g["spot"].shape))
    for ins, lots in legs:
        total += lots * unit_pnl(ins, g, spot, now)
    return total


def worst_loss(pnl):
    return float(max(-pnl.min(), 0))


def curve(pnl, g):
    """Worst PnL for each price move (over IV shocks and times), for the chart."""
    return pnl.min(axis=(0, 2))


def stress_loss(legs, spot, up, down, iv_shock, now, wake, factor=2.0):
    g = grid(spot, up * factor, min(down * factor, 0.9), iv_shock, now, wake)
    return worst_loss(book_pnl(legs, g, spot, now))


def _candidates(chain, legs, spot, up, down, g, now, wake):
    """Buyable wings: enough depth, sane spread, expiring after the trader wakes."""
    out, skipped = {"call": [], "put": []}, 0
    expiries = sorted({i["expiry"] for i in chain.values()
                       if i["kind"] != "perp" and i["expiry"] > wake + 3600})[:2]
    reach = max(up, down) * 3 + 0.02
    held = {i["symbol"] for i, _ in legs}
    shorts = {k: [i["strike"] for i, l in legs if l < 0 and i["kind"] == k] for k in ("call", "put")}
    for ins in chain.values():
        # a wing is never a contract you hold (that is a resize) and sits beyond your short strike
        if ins["symbol"] in held:
            continue
        k = ins["kind"]
        if k != "perp" and shorts[k] and (
                ins["strike"] <= max(shorts[k]) if k == "call" else ins["strike"] >= min(shorts[k])):
            continue
        if ins["kind"] == "perp" or ins["expiry"] not in expiries or ins["iv"] <= 0:
            continue
        otm = ins["strike"] >= spot if ins["kind"] == "call" else ins["strike"] <= spot
        if not otm or abs(ins["strike"] / spot - 1) > reach:
            continue
        mid = (ins["ask"] + ins["bid"]) / 2
        if ins["ask"] <= 0 or ins["bid"] <= 0 or (ins["ask"] - ins["bid"]) / mid > MAX_SPREAD:
            skipped += 1
            continue
        cv = ins["contract_value"]
        f = fee(ins, spot, ins["ask"])
        # buy at the ask now; value later at model price minus half the spread (to sell back)
        entry_adj = (value_now(ins, spot, now) - ins["ask"]) * cv - f
        exit_cost = half_spread(ins) * cv + f
        unit = unit_pnl(ins, g, spot, now) + entry_adj - exit_cost
        out[ins["kind"]].append((ins, unit, f))
    return out, skipped


def optimise_hedge(legs, chain, spot, up, down, iv_shock, now, wake, budget):
    """Cheapest one- or two-wing purchase whose worst case is within budget.
    Cost = what the hedge loses on a quiet night (premium decay + spread + fees)."""
    g = grid(spot, up, down, iv_shock, now, wake)
    base = book_pnl(legs, g, spot, now)
    naked = worst_loss(base)
    exposure = max(abs(l) for _, l in legs)
    sizes = sorted({max(1, round(exposure * k)) for k in (0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0)})
    cands, skipped = _candidates(chain, legs, spot, up, down, g, now, wake)
    quiet = int(np.argmin(np.abs(g["moves"])))

    options = {}
    for kind, items in cands.items():
        rows = [(np.zeros_like(base), 0.0, None)]  # "no wing on this side"
        for ins, unit, f in items:
            for n in sizes:
                if n <= ins["ask_size"]:
                    pnl = unit * n
                    rows.append((pnl, float(-pnl[1, quiet, 1]), (ins, n, f)))
        options[kind] = rows

    calls, puts = options["call"], options["put"]
    C = np.stack([r[0].ravel() for r in calls])
    P = np.stack([r[0].ravel() for r in puts])
    cost_c = np.array([r[1] for r in calls])
    cost_p = np.array([r[1] for r in puts])
    flat = base.ravel()
    best, fallback = None, None
    for i in range(len(C)):
        worst = -(flat + C[i] + P).min(axis=1)
        cost = cost_c[i] + cost_p
        ok = np.where(worst <= budget)[0]
        if len(ok):
            j = ok[np.argmin(cost[ok])]
            if best is None or cost[j] < best[0]:
                best = (float(cost[j]), i, int(j))
        j = int(np.argmin(worst + 0.25 * cost))
        score = float(worst[j] + 0.25 * cost[j])
        if fallback is None or score < fallback[0]:
            fallback = (score, i, j)

    chosen = best or fallback
    _, i, j = chosen
    picked = [r[2] for r in (calls[i], puts[j]) if r[2]]
    total = base + calls[i][0] + puts[j][0]
    hedged = worst_loss(total)
    info = {"skipped_thin": skipped, "considered": len(C) * len(P), "meets_budget": hedged <= budget}
    if not picked or hedged >= naked * 0.98:
        return None, info
    hedge_legs, upfront = [], 0.0
    for ins, n, f in picked:
        premium = ins["ask"] * ins["contract_value"] * n
        upfront += premium + f * n
        hedge_legs.append({"symbol": ins["symbol"], "lots": n, "price": ins["ask"],
                           "premium_usd": premium, "fees_usd": f * n * 2,
                           "notional_usd": spot * ins["contract_value"] * n})
    new_legs = legs + [(ins, n) for ins, n, _ in picked]
    info.update({"legs": hedge_legs, "worst_usd": hedged, "upfront_usd": upfront,
                 "quiet_book_usd": float(total[1, quiet, 1]),
                 "quiet_cost_usd": max(float(cost_c[i] + cost_p[j]), 0),
                 "curve": curve(total, g),
                 "stress_usd": stress_loss(new_legs, spot, up, down, iv_shock, now, wake)})
    return info, info


def resize_plan(legs, spot, up, down, iv_shock, now, wake, budget):
    """Smallest reduce-only cut (same share of every leg) that fits the budget."""
    g = grid(spot, up, down, iv_shock, now, wake)
    base = book_pnl(legs, g, spot, now)
    for pct in range(10, 101, 5):
        frac = pct / 100
        closes, cost = [], 0.0
        for ins, lots in legs:
            n = math.ceil(abs(lots) * frac - 1e-9)
            price = ins["ask"] if lots < 0 else ins["bid"]
            cost += (half_spread(ins) * ins["contract_value"] + fee(ins, spot, ins["mark"])) * n
            closes.append((ins, int(-math.copysign(n, lots)), price or ins["mark"]))
        left = base + book_pnl([(i, l) for i, l, _ in closes], g, spot, now)
        worst = worst_loss(left - cost)
        if worst <= budget:
            return {"close_pct": pct, "worst_usd": worst, "cost_usd": cost, "curve": curve(left - cost, g),
                    "legs": [{"symbol": i["symbol"], "lots": l, "price": p} for i, l, p in closes]}
    return None


STOP_SLIP = 0.003   # a stop fills as a market order: assume 0.3% worse than its trigger
GAP = 0.015         # stress test: the price jumps 1.5% straight through a trigger


def _night_eval(book, moves, spot, cv, d, u, slip):
    """A plan = a sell-stop d=(trigger_move, lots) below the price and a buy-stop u above it, held to
    wake-up. Returns (steady, whipsaw, fees): the worst loss if the price drifts to its end point and a
    stop fires only when the price ends beyond it; and the worst loss if one stop fires and the price
    then turns back (anywhere short of the other trigger)."""
    prices = spot * (1 + moves)

    def leg(side, trig, n):
        if not n:
            return np.zeros_like(moves), 0.0
        px = spot * (1 + trig)
        fill = px * (1 - slip) if side < 0 else px * (1 + slip)
        fee_usd = PERP_FEE_RATE * px * cv * n
        return side * n * cv * (prices - fill) - fee_usd, fee_usd

    pd, fd = leg(-1, d[0], d[1])
    pu, fu = leg(+1, u[0], u[1])
    below = (moves <= d[0]) if d[1] else np.zeros_like(moves, bool)
    above = (moves >= u[0]) if u[1] else np.zeros_like(moves, bool)
    steady = book + np.where(below, pd, 0) + np.where(above, pu, 0)
    inf = np.full_like(moves, np.inf)
    whip = np.minimum(np.where(~below & ~above & (pd != 0), book + pd, inf),
                      np.where(~below & ~above & (pu != 0), book + pu, inf))
    return -min(steady.min(), 0), (-min(whip.min(), 0) if np.isfinite(whip).any() else 0.0), fd + fu


def night_plan(legs, chain, spot, up, down, iv_shock, now, wake, budget):
    """Stop orders on the perpetual that cost nothing unless the price crosses a trigger.
    Keeps the worst steady-move loss within budget and the whipsaw loss within 1.5x budget,
    with triggers as far away as possible so they rarely fire."""
    perp = next((i for i in chain.values() if i["kind"] == "perp"), None)
    if not perp or not legs:
        return None
    g = grid(spot, up, down, iv_shock, now, wake)
    moves = g["moves"]
    book = book_pnl(legs, g, spot, now)[1].min(axis=1)   # at wake-up, worst IV case
    cv = perp["contract_value"]
    exposure = sum(abs(l) * i["contract_value"] for i, l in legs) / cv
    sizes = [0] + sorted({max(1, round(exposure * k)) for k in (0.25, 0.5, 0.75, 1.0, 1.25)})
    fracs = (0.2, 0.3, 0.4, 0.55, 0.7, 0.85)
    downs = [(-down * f, n) for f in fracs for n in sizes]
    ups = [(up * f, n) for f in fracs for n in sizes]
    strict, loose, fallback = None, None, None
    for d in downs:
        for u in ups:
            if not d[1] and not u[1]:
                continue
            steady, whip, _ = _night_eval(book, moves, spot, cv, d, u, STOP_SLIP)
            reach = (abs(d[0]) if d[1] else down) + (u[0] if u[1] else up)
            key = (-reach, d[1] + u[1])
            # first choice: even a whipsaw stays in budget; second: a whipsaw stays within 1.5x
            if steady <= budget and whip <= budget and (strict is None or key < strict[0]):
                strict = (key, d, u)
            if steady <= budget and whip <= 1.5 * budget and (loose is None or key < loose[0]):
                loose = (key, d, u)
            score = steady + 0.5 * whip
            if fallback is None or score < fallback[0]:
                fallback = (score, d, u)
    best = strict or loose
    d, u = (best or fallback)[1:]
    steady, whip, fees = _night_eval(book, moves, spot, cv, d, u, STOP_SLIP)
    gap, _, _ = _night_eval(book, moves, spot, cv, d, u, STOP_SLIP + GAP)
    tick = 0.5 if perp["symbol"].startswith("BTC") else 0.05
    out_legs = []
    for side, (m, n) in (("sell", d), ("buy", u)):
        if n:
            px = round(spot * (1 + m) / tick) * tick
            out_legs.append({"symbol": perp["symbol"], "side": side, "lots": int(n), "stop_price": px,
                             "trigger_pct": m * 100, "notional_usd": px * cv * n})
    return {"legs": out_legs, "worst_usd": steady, "whipsaw_usd": whip, "gap_worst_usd": gap,
            "meets_budget": best is not None, "fees_if_fired_usd": fees, "quiet_cost_usd": 0.0,
            "considered": len(downs) * len(ups)}


def recommend(out, pred, budget):
    """Choose between the stop-order Night Plan and the option hedge, with the reason."""
    plan, hedge = out.get("night_plan"), out.get("hedge")
    events = sorted({e["name"] for e in pred.get("events", [])} | set(pred.get("forced_events", [])))
    if not plan or not plan["meets_budget"]:
        return "HEDGE", ("Stop orders can't keep this position inside the budget once a whipsaw (the price "
                         "triggers a stop, then turns back) is counted, so options are needed.")
    if not (hedge and hedge["meets_budget"]):
        return "NIGHT_PLAN", "No option hedge fits the budget; stop orders cost nothing unless they fire."
    if events:
        return "HEDGE", (f"{' and '.join(events)} tonight can make the price jump past a trigger, and a stop "
                         f"can't protect against a jump. Bought options can.")
    if plan["whipsaw_usd"] > budget:
        return "HEDGE", ("If a stop fired and the price turned back, the Night Plan would lose more than the "
                         "budget. Bought options don't have that problem.")
    if plan["gap_worst_usd"] > 2 * budget:
        return "HEDGE", "If the price jumped through the trigger, the stop plan would lose more than twice the budget."
    return "NIGHT_PLAN", ("No big event tonight, so the protection can wait on Delta as stop orders and cost "
                          "nothing unless the price moves, while the option hedge costs money even on a quiet night.")


def assess(legs, chain, pred, iv_shock, now, wake, budget):
    """Full decision for one underlying. `legs` is a list of (instrument, signed lots)."""
    spot = next(i["spot"] for i in chain.values())
    up, down = pred["up"], pred["down"]
    g = grid(spot, up, down, iv_shock, now, wake)
    base = book_pnl(legs, g, spot, now) if legs else np.zeros((2, *g["spot"].shape))
    naked = worst_loss(base)
    quiet = int(np.argmin(np.abs(g["moves"])))
    out = {"spot": spot, "worst_usd": naked, "moves": (g["moves"] * 100).round(3).tolist(),
           "quiet_usd": float(base[1, quiet, 1]),
           "curve": curve(base, g), "hedge": None, "resize": None,
           "stress_usd": stress_loss(legs, spot, up, down, iv_shock, now, wake) if legs else 0.0,
           "hedge_info": None, "night_plan": None, "recommend": None, "recommend_reason": None}
    if naked <= budget:
        out["action"] = "NO_ACTION"
    else:
        hedge, info = optimise_hedge(legs, chain, spot, up, down, iv_shock, now, wake, budget)
        out["hedge"] = hedge
        out["hedge_info"] = {k: info[k] for k in ("skipped_thin", "considered", "meets_budget")}
        out["resize"] = resize_plan(legs, spot, up, down, iv_shock, now, wake, budget)
        out["night_plan"] = night_plan(legs, chain, spot, up, down, iv_shock, now, wake, budget)
        out["recommend"], out["recommend_reason"] = recommend(out, pred, budget)
        if (hedge and hedge["meets_budget"]) or (out["night_plan"] and out["night_plan"]["meets_budget"]):
            out["action"] = "HEDGE"
        elif out["resize"]:
            out["action"] = "RESIZE"
        else:
            out["action"] = "PAUSE"
    if pred["unsure"]:
        out["action"] = "PAUSE"  # guardrail: when unsure, only stop new entries
    if out["action"] != "HEDGE":   # a recommendation only makes sense when there is something to place
        out["recommend"] = out["recommend_reason"] = None
        out["night_plan"] = None if out["action"] == "PAUSE" else out["night_plan"]
    return out


def gate_order(legs, ins, lots, chain, pred, iv_shock, now, wake, budget, approval_lots):
    """Trading Bot gateway: ALLOW, CAP, HOLD for approval or BLOCK an incoming bot order."""
    spot = next(i["spot"] for i in chain.values())
    g = grid(spot, pred["up"], pred["down"], iv_shock, now, wake)
    unit = unit_pnl(ins, g, spot, now)
    base = book_pnl(legs, g, spot, now) if legs else np.zeros_like(unit)
    before = worst_loss(base)

    def trade_cost(n):
        return (half_spread(ins) * ins["contract_value"] + fee(ins, spot, ins["mark"])) * n

    def after(n):
        n_signed = int(math.copysign(n, lots))
        cost = trade_cost(n)
        return worst_loss(base + unit * n_signed - cost)

    size = abs(lots)
    full = after(size)
    held = dict((i["symbol"], l) for i, l in legs).get(ins["symbol"], 0)
    reduces = held * lots < 0 and size <= abs(held)
    out = {"worst_before_usd": before, "worst_after_usd": full, "requested_lots": size}
    # Buying back a short option only shrinks the maximum possible loss, even when it removes
    # an offset inside the scenario range. Closing anything else must not add scenario risk
    # (selling a protective long would).
    buys_back_short = ins["kind"] != "perp" and lots > 0
    if reduces and (buys_back_short or full <= before + trade_cost(size) + 1e-9):
        return {**out, "verdict": "ALLOW", "lots": size, "reason": "reduces an existing position"}
    if pred["unsure"]:
        return {**out, "verdict": "BLOCK", "lots": 0, "reason": "model unsure: new entries are paused"}
    fits = full <= budget or full <= before
    if fits:
        if size > approval_lots:
            return {**out, "verdict": "HOLD", "lots": 0,
                    "reason": f"within budget but larger than {approval_lots} lots: waits for your OK"}
        return {**out, "verdict": "ALLOW", "lots": size, "reason": "stays within your overnight budget"}
    lo, hi = 0, size
    while lo < hi:  # largest size that still fits
        mid = (lo + hi + 1) // 2
        lo, hi = (mid, hi) if after(mid) <= budget else (lo, mid - 1)
    lo = min(lo, approval_lots)
    if lo > 0:
        return {**out, "verdict": "CAP", "lots": lo, "worst_after_usd": after(lo),
                "reason": "full size would break your budget: sent at a smaller size"}
    return {**out, "verdict": "BLOCK", "lots": 0, "reason": "any size breaks your overnight budget"}
