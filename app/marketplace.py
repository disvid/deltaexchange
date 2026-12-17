"""Subscribe Guard: checks every Algo Marketplace strategy against its own live trade record.

Data comes from Delta's public Marketplace endpoints (no key needed):
  GET /v2/strategies                          list, backtest headline, subscriber stats
  GET /v2/strategies/trades?strategy_id=<id>  every live trade (fills with timestamps, P&L per $1,000)
A copy of the last good download is kept in data/marketplace.json so the page still works offline.
"""
import json
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from . import config, delta

log = logging.getLogger("marketplace")
DAY = 86400
IST = 19800                     # seconds east of UTC
CAPITAL = 1000.0                # Delta's live record is P&L on $1,000
SNAPSHOT = Path(__file__).resolve().parent.parent / "data" / "marketplace.json"
TTL = 900
MIN_ANNUAL = 10.0               # % a year live; below this the reward does not justify the dips
_lock = threading.Lock()
_mem = {"t": 0.0, "data": None, "source": None}


# ---------- data ----------

def _ts(s):
    from datetime import datetime
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def _compact(trade):
    """Open time, close time (None while any leg is still open), P&L, and the open legs (contracts per $1,000)."""
    fills = trade.get("fills") or []
    times = [_ts(f["created_at"]) for f in fills if f.get("created_at")]
    if not times:
        return None
    net: dict = {}
    for f in fills:
        size = float(f.get("size") or 0) * (1 if f.get("side") == "buy" else -1)
        net[f.get("product_symbol")] = net.get(f.get("product_symbol"), 0.0) + size
    open_legs = {k: round(v, 6) for k, v in net.items() if abs(v) > 1e-9}
    return {"id": trade.get("trade_id"), "open": min(times),
            "close": None if open_legs else max(times),
            "pnl": float(trade.get("pnl") or 0),
            "symbol": fills[0].get("product_symbol"), "open_legs": open_legs}


def _download():
    strategies = delta._get("/v2/strategies")

    def trades(s):
        rows = delta._get("/v2/strategies/trades", {"strategy_id": s["id"]})
        return [t for t in (_compact(r) for r in rows) if t]

    with ThreadPoolExecutor(6) as ex:
        all_trades = list(ex.map(trades, strategies))
    out = []
    for s, tr in zip(strategies, all_trades):
        bt = s.get("backtest") or {}
        specs = s.get("specs") or {}
        out.append({"id": s["id"], "name": s["name"], "tags": s.get("tags") or [],
                    "creator": (s.get("creator_details") or {}).get("name"),
                    "launch": specs.get("launch_date"), "min_copy": specs.get("min_copy_amount"),
                    "stats": s.get("stats") or {},
                    "backtest": {"annual_pct": _f(bt.get("annualized_return")), "drawdown_pct": _f(bt.get("drawdown")),
                                 "start": bt.get("start_date"), "end": bt.get("end_date")},
                    "trades": sorted(tr, key=lambda t: t["open"])})
    return {"fetched_at": time.time(), "strategies": out}


def _inr(v):
    """Indian digit grouping: 139100 -> 1,39,100."""
    n = str(int(round(v)))
    head, tail = n[:-3], n[-3:]
    while len(head) > 2:
        tail = head[-2:] + "," + tail
        head = head[:-2]
    return (head + "," + tail) if head else tail


def _f(x):
    try:
        return float(str(x).strip())
    except (TypeError, ValueError):
        return None


def load(force=False):
    """Live data (cached 15 min). Falls back to the saved snapshot if Delta can't be reached."""
    with _lock:
        if not force and _mem["data"] and time.time() - _mem["t"] < TTL:
            return _mem["data"], _mem["source"]
        try:
            data = _download()
            source = "live"
            try:
                SNAPSHOT.write_text(json.dumps(data, separators=(",", ":")))
            except OSError:
                pass
        except Exception as e:  # noqa: BLE001 - any failure means use the snapshot
            log.warning("Marketplace download failed, using snapshot: %s", e)
            if not SNAPSHOT.exists():
                raise delta.DeltaError("Marketplace data unavailable and no snapshot saved yet") from e
            data = json.loads(SNAPSHOT.read_text())
            source = "snapshot"
        _mem.update(t=time.time(), data=data, source=source)
        return data, source


# ---------- checks ----------

def _daily(trades, now):
    """P&L per IST calendar day (on $1,000), from the day of the first trade until today."""
    closed = [t for t in trades if t["close"]]
    if not closed:
        return None, None
    d0 = int((trades[0]["open"] + IST) // DAY)
    d1 = int((now + IST) // DAY)
    daily = np.zeros(d1 - d0 + 1)
    for t in closed:
        i = int((t["close"] + IST) // DAY) - d0
        if 0 <= i < len(daily):
            daily[i] += t["pnl"]
    return daily, d0


def _held_overnight(t, now):
    """True if the trade was open at any time between 00:00 and 06:00 IST."""
    end = t["close"] or now
    day = int((t["open"] + IST) // DAY)
    while day * DAY - IST < end:
        a = day * DAY - IST
        if t["open"] < a + 6 * 3600 and end > a:
            return True
        day += 1
    return False


def _bootstrap(daily, days=30, paths=3000, block=5, seed=7):
    """Resample its own live days in 5-day blocks: 30-day loss and drawdown ranges (% of capital)."""
    rng = np.random.default_rng(seed)
    n = len(daily)
    if n < block * 3:
        return None
    nb = -(-days // block)
    starts = rng.integers(0, n - block + 1, size=(paths, nb))
    idx = (starts[:, :, None] + np.arange(block)).reshape(paths, -1)[:, :days]
    path = np.cumsum(daily[idx], axis=1) / CAPITAL * 100
    end = path[:, -1]
    peak = np.maximum.accumulate(np.concatenate([np.zeros((paths, 1)), path], axis=1), axis=1)[:, 1:]
    dd = (peak - path).max(axis=1)
    return {"p_loss": float((end < 0).mean()), "median": float(np.median(end)),
            "bad_5pct": float(np.percentile(end, 5)), "dd95": float(np.percentile(dd, 95))}


def analyse(s, budget_inr=10000.0, now=None):
    now = now or time.time()
    tr = s["trades"]
    daily, _ = _daily(tr, now) if tr else (None, None)
    st = s.get("stats") or {}
    subs_pnl, aum = _f(st.get("pnl")), _f(st.get("aum"))
    base = {"id": s["id"], "name": s["name"], "creator": s.get("creator"), "tags": s.get("tags"),
            "launch": s.get("launch"), "subscribers": st.get("subscribers"), "aum_usd": aum,
            "subscriber_pnl_usd": subs_pnl, "backtest_annual_pct": s["backtest"]["annual_pct"],
            "backtest_drawdown_pct": s["backtest"]["drawdown_pct"], "trades": len(tr)}
    if daily is None or len(daily) < 14:
        return {**base, "verdict": "WAIT", "headline": "Too few live trades to judge",
                "reasons": ["It has under two weeks of live trades. Delta's card can only show the backtest."],
                "live_days": 0 if daily is None else len(daily)}

    eq = np.cumsum(daily)
    days = len(daily)
    live_pct = eq[-1] / CAPITAL * 100
    live_annual = live_pct * 365 / days
    peak = np.maximum.accumulate(np.concatenate([[0.0], eq]))[1:]
    max_dd = float(((peak - eq) / (CAPITAL + peak)).max() * 100)
    off_peak = float((peak[-1] - eq[-1]) / (CAPITAL + peak[-1]) * 100)
    last7 = float((eq[-1] - (eq[-8] if days > 7 else 0)) / CAPITAL * 100)
    last30 = float((eq[-1] - (eq[-31] if days > 30 else 0)) / CAPITAL * 100)
    # Recent form: a strategy whose gains all came early and has gone nowhere for 90 days is not a clean buy.
    last90 = float((eq[-1] - eq[-91]) / CAPITAL * 100) if days > 90 else None
    flat90 = last90 is not None and last90 < MIN_ANNUAL * 90 / 365

    # Joining on any past day and holding 30 days: how often did that lose money?
    fwd = 30
    starts = range(0, days - fwd)
    win30 = np.array([eq[i + fwd] - eq[i] for i in starts]) / CAPITAL * 100 if days > fwd + 5 else np.array([])
    lose_share = float((win30 < 0).mean()) if len(win30) else None
    roll30 = np.array([eq[i] - (eq[i - 30] if i >= 30 else 0) for i in range(30, days)]) / CAPITAL * 100
    hot = bool(len(roll30) >= 20 and last30 > 0 and last30 >= np.percentile(roll30, 75))

    closed = [t for t in tr if t["close"]]
    night = [t for t in tr if _held_overnight(t, now)]
    night_share = len(night) / len(tr)
    worst_night = min([t["pnl"] for t in night if t["close"]] or [0.0]) / CAPITAL * 100
    worst_trade = min(t["pnl"] for t in closed) / CAPITAL * 100 if closed else 0.0
    boot = _bootstrap(daily)

    budget_usd = budget_inr / config.INR_PER_USD
    dd95 = boot["dd95"] if boot else max(max_dd, 1.0)
    max_amount_usd = budget_usd / max(dd95 / 100, 0.01)

    subs_bad = subs_pnl is not None and subs_pnl < 0
    gap = (s["backtest"]["annual_pct"] or 0) - live_annual
    reasons = []
    if s["backtest"]["annual_pct"] is not None:
        reasons.append(f"Backtest promised {s['backtest']['annual_pct']:.0f}% a year. Live since {s.get('launch')}: "
                       f"{live_pct:+.1f}% in {days} days (≈{live_annual:+.0f}% a year).")
    if subs_pnl is not None and aum:
        if subs_bad and live_pct > 0:
            reasons.append(f"The strategy made money, yet its {st.get('subscribers')} subscribers are down "
                           f"${-subs_pnl:,.0f} in total (Delta's own figure). Many joined late or left during a dip.")
        else:
            reasons.append(f"Delta reports its {st.get('subscribers')} subscribers at {'-' if subs_bad else '+'}${abs(subs_pnl):,.0f} in total.")
    if lose_share is not None:
        reasons.append(f"Joining on a random past day and holding 30 days lost money {lose_share*100:.0f}% of the time.")
    if hot:
        reasons.append(f"It is on a hot run: +{last30:.1f}% in the last 30 days, in its best quarter of months. "
                       f"Entries after runs like this are the ones that most often disappoint.")
    if off_peak > 5:
        reasons.append(f"It is {off_peak:.1f}% below its best level (worst live dip so far {max_dd:.1f}%).")
    if night_share > 0.3:
        reasons.append(f"{night_share*100:.0f}% of its trades stay open between midnight and 6 am IST; "
                       f"the worst of those lost {-worst_night:.1f}% of capital.")
    if boot:
        reasons.append(f"From its own live days (3,000 simulated months): {boot['p_loss']*100:.0f}% chance of being down after "
                       f"30 days; in a bad month (1 in 20) the dip reaches {dd95:.1f}%.")

    if days < 60:
        verdict, headline = "WAIT", "Too new: mostly backtest so far"
    elif live_pct < 0 or live_annual < 0:
        verdict, headline = "AVOID", "Losing money live"
    elif live_annual < MIN_ANNUAL:
        verdict, headline = "AVOID", "Barely making money live"
        reasons.insert(0, f"Live it earns about {live_annual:.0f}% a year, under the {MIN_ANNUAL:.0f}% we ask for, "
                       f"while its dips have reached {max_dd:.0f}%. Not worth the risk.")
    elif hot or flat90 or (lose_share is not None and lose_share >= 0.4):
        verdict, headline = "STAGGER", "Join in 3 parts, one each week"
        if flat90 and not hot:
            reasons.insert(0, f"Flat lately: {last90:+.1f}% in the last 90 days, under the {MIN_ANNUAL:.0f}%-a-year pace "
                              f"we ask for. Most of its gains came earlier, so join gradually.")
    else:
        verdict, headline = "OK", "Fine to subscribe at the size below"
    if verdict in ("OK", "STAGGER"):
        reasons.append(f"For a ₹{_inr(budget_inr)} worst-month budget, keep it to about "
                       f"₹{_inr(round(max_amount_usd * config.INR_PER_USD, -2))} (${max_amount_usd:,.0f}).")

    score = (boot["median"] / max(dd95, 1) if boot else -9) - (2 if verdict == "AVOID" else 0) - (1 if verdict == "WAIT" else 0)
    return {**base, "verdict": verdict, "headline": headline, "reasons": reasons, "score": round(float(score), 3),
            "live_days": days, "live_pct": round(float(live_pct), 1), "live_annual_pct": round(float(live_annual), 1),
            "headline_gap_pct": round(float(gap), 1), "max_dd_pct": round(max_dd, 1), "off_peak_pct": round(off_peak, 1),
            "last7_pct": round(last7, 1), "last30_pct": round(last30, 1), "hot": hot,
            "last90_pct": None if last90 is None else round(last90, 1), "flat90": flat90,
            "lose30_share": None if lose_share is None else round(lose_share, 2),
            "night_share": round(night_share, 2), "worst_night_pct": round(worst_night, 1),
            "worst_trade_pct": round(worst_trade, 1), "sim": boot,
            "max_amount_inr": round(max_amount_usd * config.INR_PER_USD, -2), "max_amount_usd": round(max_amount_usd),
            "equity": [round(float(v / CAPITAL * 100), 2) for v in eq]}


def report(budget_inr=10000.0):
    data, source = load()
    rows = [analyse(s, budget_inr) for s in data["strategies"]]
    rows.sort(key=lambda r: r.get("score", -99), reverse=True)
    by7 = sorted(rows, key=lambda r: r.get("last7_pct") or -99, reverse=True)
    for i, r in enumerate(by7):
        r["rank_7d"] = i + 1
    for i, r in enumerate(rows):
        r["rank_smart"] = i + 1
    summary = {
        "strategies": len(rows),
        "subscribers_down": sum(1 for r in rows if (r.get("subscriber_pnl_usd") or 0) < 0),
        "strategy_up_subs_down": sum(1 for r in rows if (r.get("subscriber_pnl_usd") or 0) < 0 and (r.get("live_pct") or 0) > 0),
        "live_below_backtest": sum(1 for r in rows if r.get("live_annual_pct") is not None and r.get("backtest_annual_pct")
                                   and r["live_annual_pct"] < r["backtest_annual_pct"] / 2),
        "verdicts": {v: sum(1 for r in rows if r["verdict"] == v) for v in ("OK", "STAGGER", "WAIT", "AVOID")},
    }
    return {"source": source, "fetched_at": data["fetched_at"], "budget_inr": budget_inr, "summary": summary, "rows": rows}


# ---------- after you join: the watch ----------

WATCH_FILE = SNAPSHOT.parent / "watch.json"
_watch: dict = {}


def _sim_n(daily, n):
    """Range of outcomes over n days, from the strategy's own live days before you joined."""
    n = int(min(max(n, 1), 90))
    b = _bootstrap(daily, days=n) if len(daily) >= 15 else None
    return b


def _status(daily_before, path):
    """Compare the stretch since joining with what is normal for this strategy over the same number of days."""
    n = len(path)
    if n == 0:
        return "NORMAL", None, 0.0, 0.0
    peak = np.maximum.accumulate(np.concatenate([[0.0], path]))[1:]
    dip = float((peak - path).max())
    end = float(path[-1])
    sim = _sim_n(daily_before, n)
    if not sim:
        return "NORMAL", None, dip, end
    unusual = dip > sim["dd95"] or end < sim["bad_5pct"]
    return ("UNUSUAL" if unusual else "NORMAL"), sim, dip, end


def watch_one(w, now=None):
    now = now or time.time()
    data, source = load()
    s = next((x for x in data["strategies"] if x["id"] == w["strategy_id"]), None)
    if not s:
        return {**w, "error": "Strategy no longer listed"}
    daily, d0 = _daily(s["trades"], now)
    if daily is None:
        return {**w, "error": "No live trades yet"}
    j = int((w["joined"] + IST) // DAY) - d0
    j = max(0, min(j, len(daily) - 1))
    pct = daily / CAPITAL * 100                      # % of capital per day
    before = daily[:j]
    amount_usd = w["amount_inr"] / config.INR_PER_USD
    budget_usd = w["budget_inr"] / config.INR_PER_USD

    # Tranches: all at once, or a third now and a third after 7 and 14 days, skipped if it is in an unusual dip then.
    parts = [(0, 1.0)] if w["plan"] == "now" else [(0, 1 / 3), (7, 1 / 3), (14, 1 / 3)]
    tranches, deployed_usd, pnl_usd = [], 0.0, 0.0
    for k, (offset, frac) in enumerate(parts):
        at = j + offset
        due = w["joined"] + offset * DAY
        if at >= len(daily):
            tranches.append({"n": k + 1, "due": due, "state": "upcoming", "usd": round(amount_usd * frac), "inr": round(w["amount_inr"] * frac)})
            continue
        st, _, dip_then, _ = _status(before, np.cumsum(pct[j:at])) if offset else ("NORMAL", None, 0, 0)
        if st == "UNUSUAL":
            tranches.append({"n": k + 1, "due": due, "state": "skipped",
                             "why": f"It was {dip_then:.1f}% into a dip that is unusual for it", "usd": round(amount_usd * frac),
                             "inr": round(w["amount_inr"] * frac)})
            continue
        usd = amount_usd * frac
        deployed_usd += usd
        pnl_usd += usd * pct[at:].sum() / 100
        tranches.append({"n": k + 1, "due": due, "state": "in", "usd": usd, "inr": round(w["amount_inr"] * frac)})

    path = np.cumsum(pct[j:])
    status, sim, dip, end = _status(before, path)

    # When would the watch first have warned you? Check each day since joining, using only data up to that day.
    first_flag = None
    if status != "NORMAL":
        for k in range(1, len(path) + 1):
            st_k, _, _, end_k = _status(before, path[:k])
            if st_k != "NORMAL":
                money = sum(t["usd"] * pct[j + o:j + k].sum() / 100
                            for t, (o, _) in zip(tranches, parts) if t["state"] == "in" and o < k)
                first_flag = {"day": k, "time": w["joined"] + k * DAY, "result_pct": round(float(end_k), 2),
                              "pnl_inr": round(money * config.INR_PER_USD)}
                break
    days_in = len(path)
    loss_usd = -min(0.0, pnl_usd)
    if loss_usd > budget_usd:
        status = "OVER_BUDGET"
    open_trade = next((t for t in reversed(s["trades"]) if t["close"] is None), None)
    open_now = open_trade is not None
    scale = amount_usd / CAPITAL
    open_legs = [{"symbol": sym, "lots": int(round(n * scale)), "per_1000": n}
                 for sym, n in ((open_trade or {}).get("open_legs") or {}).items()]
    night_share = sum(1 for t in s["trades"] if _held_overnight(t, now)) / max(len(s["trades"]), 1)
    usual = _usual_schedule(s["trades"], now)
    nxt = next((t for t in tranches if t["state"] == "upcoming"), None)

    lines = [f"Since you joined {days_in} day{'s' if days_in != 1 else ''} ago it has made {end:+.1f}% on capital; your money in it: "
             f"{'+' if pnl_usd >= 0 else '−'}₹{_inr(abs(pnl_usd) * config.INR_PER_USD)}."]
    if sim:
        lines.append(f"What is normal over {days_in} day{'s' if days_in != 1 else ''}, from its {len(before)} live days before you joined: "
                     f"only 1 time in 20 does it dip more than {sim['dd95']:.1f}% or end below {sim['bad_5pct']:+.1f}%. "
                     f"Yours: a {dip:.1f}% dip, ending at {end:+.1f}%.")
    else:
        lines.append("It had too little live history before you joined to say what is normal; judging by results only.")
    if status == "NORMAL":
        action = "Hold. This is ordinary noise for this strategy."
    elif status == "UNUSUAL":
        action = ("Outside its normal range. Pause the next part and consider exiting on Delta "
                  "(Algo Marketplace → your strategy → Exit).")
    else:
        action = (f"Your loss (₹{_inr(loss_usd * config.INR_PER_USD)}) is past your budget of ₹{_inr(w['budget_inr'])}. "
                  "Exit on Delta or lower the amount.")
    if first_flag:
        saved = -(pnl_usd * config.INR_PER_USD) + first_flag["pnl_inr"]
        lines.append(f"The watch would have warned you on {time.strftime('%d %b', time.gmtime(first_flag['time'] + IST))} "
                     f"(day {first_flag['day']}), when your result was {'+' if first_flag['pnl_inr'] >= 0 else '−'}"
                     f"₹{_inr(abs(first_flag['pnl_inr']))}. Exiting then would have saved about ₹{_inr(max(saved, 0))}.")
    if nxt and status == "NORMAL":
        lines.append(f"Next part (₹{_inr(nxt['inr'])}) is due {time.strftime('%d %b', time.gmtime(nxt['due'] + IST))}: add it if it stays normal.")
    if open_now:
        lines.append("It has a trade open right now; Away Mode can include it tonight.")
    return {**w, "name": s["name"], "status": status, "action": action, "lines": lines, "days_in": days_in,
            "dip_pct": round(dip, 2), "result_pct": round(end, 2), "sim": sim, "tranches": tranches,
            "deployed_inr": round(deployed_usd * config.INR_PER_USD), "pnl_inr": round(pnl_usd * config.INR_PER_USD),
            "path": [round(float(v), 2) for v in path], "open_now": open_now, "first_flag": first_flag,
            "open_legs": open_legs, "open_since": open_trade["open"] if open_trade else None,
            "night_share": round(night_share, 2), "usual": usual, "source": source}


def _usual_schedule(trades, now):
    """When it usually opens (IST clock time) and how long it holds, from its last 20 closed trades."""
    closed = [t for t in trades if t["close"]][-20:]
    if len(closed) < 5:
        return None
    mins = np.array([((t["open"] + IST) % DAY) / 60 for t in closed])
    ang = mins / 1440 * 2 * np.pi                       # circular mean, so 23:50 and 00:10 average to midnight
    m = int(round((np.arctan2(np.sin(ang).mean(), np.cos(ang).mean()) % (2 * np.pi)) / (2 * np.pi) * 1440)) % 1440
    hold = float(np.median([(t["close"] - t["open"]) / 3600 for t in closed]))
    last = max(t["open"] for t in trades)
    return {"open_ist": f"{m // 60:02d}:{m % 60:02d}", "hold_hours": round(hold, 1),
            "overnight": bool(np.mean([_held_overnight(t, now) for t in closed]) >= 0.5),
            "days_since_last": int((now - last) // DAY)}


def _save_watch():
    try:
        WATCH_FILE.write_text(json.dumps(list(_watch.values())))
    except OSError:
        pass


def _load_watch():
    if not _watch and WATCH_FILE.exists():
        try:
            for w in json.loads(WATCH_FILE.read_text()):
                _watch[w["id"]] = w
        except (OSError, ValueError):
            pass


def add_watch(strategy_id, amount_inr, budget_inr, joined, plan):
    _load_watch()
    import uuid
    w = {"id": uuid.uuid4().hex[:8], "strategy_id": int(strategy_id), "amount_inr": float(amount_inr),
         "budget_inr": float(budget_inr), "joined": float(joined), "plan": "now" if plan == "now" else "parts"}
    for k in [k for k, v in _watch.items() if v["strategy_id"] == w["strategy_id"]]:
        _watch.pop(k)                      # one watch per strategy: the latest one wins
    _watch[w["id"]] = w
    _save_watch()
    return watch_one(w)


def list_watch():
    _load_watch()
    return [watch_one(w) for w in _watch.values()]


def remove_watch(wid):
    _load_watch()
    _watch.pop(wid, None)
    _save_watch()
