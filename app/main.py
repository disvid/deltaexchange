import hmac
import logging
import threading
import time
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import config, delta, explain, marketplace, model, replay, risk

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
app = FastAPI(title="Delta Autopilot")
# The Chrome extension calls this API from its own origin. Only extension origins are allowed.
app.add_middleware(CORSMiddleware, allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
                   allow_methods=["GET", "POST"], allow_headers=["Content-Type"])
STATE = {"ready": False, "error": None}
PLANS: dict = {}    # plan_id -> server-built orders (clients can only send these)
ARMED: dict = {}    # session_id -> armed Away Mode
latest_armed: list = []
LAST_ORDER: dict = {}    # last order Delta accepted, shown in the status strip


def _warmup():
    while True:
        try:
            for u in config.UNDERLYINGS:
                model.history(u)
            model.train()
            STATE.update(ready=True, error=None)
            return
        except Exception as e:  # keep retrying; the UI shows the reason
            logging.exception("warmup failed")
            STATE["error"] = str(e)
            time.sleep(20)


@app.on_event("startup")
def startup():
    threading.Thread(target=_warmup, daemon=True).start()


@app.exception_handler(delta.DeltaError)
def delta_error(_: Request, e: delta.DeltaError):
    return JSONResponse({"detail": str(e)}, status_code=502)


@app.exception_handler(ValueError)
def value_error(_: Request, e: ValueError):
    return JSONResponse({"detail": str(e)}, status_code=400)


def need_model():
    if not STATE["ready"]:
        raise HTTPException(503, STATE["error"] or "Model is training on Delta candles, try again shortly")


# ---------- inputs ----------

class Position(BaseModel):
    symbol: str = Field(max_length=40)
    lots: int = Field(ge=-100000, le=100000)


class Scenario(BaseModel):
    positions: list[Position] = Field(min_length=1, max_length=12)
    budget_inr: float = Field(gt=0, le=1e9)
    wake: str = Field("08:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    iv_shock: float | None = Field(None, ge=0, le=2)
    move_multiplier: float = Field(1.0, ge=0.25, le=4)
    events: list[str] = Field(default_factory=list, max_length=2)
    session_id: str = Field("", max_length=64)


class Signal(Scenario):
    symbol: str = Field(max_length=40)
    side: str = Field(pattern="^(buy|sell)$")
    lots: int = Field(ge=1, le=100000)
    approval_lots: int = Field(100, ge=0, le=100000)


class Execute(BaseModel):
    plan_id: str = Field(max_length=64)


class Replay(BaseModel):
    underlying: str = Field("ETH", pattern="^(BTC|ETH)$")
    date: str = Field("2026-11-17", pattern=r"^\d{4}-\d{2}-\d{2}$")
    sleep: str = Field("23:40", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    wake: str = Field("08:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    budget_inr: float = Field(500, gt=0, le=1e9)
    call_strike: int | None = Field(None, gt=0)
    put_strike: int | None = Field(None, gt=0)
    lots: int = Field(100, ge=1, le=100000)


class Backtest(BaseModel):
    underlying: str = Field("BTC", pattern="^(BTC|ETH)$")
    nights: int = Field(90, ge=20, le=180)
    otm_pct: float = Field(2.0, ge=0.5, le=10)
    budget_inr: float = Field(1000, gt=0, le=1e9)
    lots: int = Field(100, ge=1, le=100000)


# ---------- helpers ----------

def next_wake(hhmm, now):
    today = time.strftime("%Y-%m-%d", time.gmtime(now + 19800))
    t = replay.ist_ts(today, hhmm)
    while t <= now + 1800:
        t += 86400
    return t


def load_chains(symbols):
    chains = {}
    for s in symbols:
        und = next((u for u in config.UNDERLYINGS if f"-{u}-" in s or s == f"{u}USD"), None)
        if not und:
            raise ValueError(f"{s}: only BTC and ETH options and perpetuals are supported")
        chains.setdefault(und, delta.chain(und))
        if s not in chains[und]:
            raise ValueError(f"{s} is not live on Delta right now")
    return chains


def keep_live(positions):
    """Split positions into those Delta lists right now and those it doesn't (testnet-only or expired),
    so one odd contract in an imported account never stops the whole analysis."""
    kept, skipped, chains = [], [], {}
    for p in positions:
        und = next((u for u in config.UNDERLYINGS if f"-{u}-" in p.symbol or p.symbol == f"{u}USD"), None)
        if und and und not in chains:
            chains[und] = delta.chain(und)
        (kept if und and p.symbol in chains[und] else skipped).append(p)
    if not kept:
        raise ValueError("None of these contracts is live on Delta right now: " + ", ".join(p.symbol for p in skipped))
    return kept, [p.symbol for p in skipped]


def legs_for(und, chain, positions):
    net: dict = {}
    for p in positions:
        if p.symbol in chain:
            net[p.symbol] = net.get(p.symbol, 0) + p.lots
    return [(chain[s], n) for s, n in net.items() if n]


def predict_for(und, sc: Scenario, now, wake):
    forced = [e for e in sc.events if e in ("FOMC", "CPI")]
    p = model.predict(und, (wake - now) / 3600, force_events=forced)
    p["up"] *= sc.move_multiplier
    p["down"] = min(p["down"] * sc.move_multiplier, 0.9)
    return p


def make_plan(kind, orders):
    pid = uuid.uuid4().hex[:12]
    if len(PLANS) > 2000:
        PLANS.clear()
    PLANS[pid] = {"kind": kind, "orders": orders, "sent": False, "created": time.time()}
    return pid


def order_for(symbol, signed_lots, price, reduce_only, tag):
    o = {"product_symbol": symbol, "size": min(abs(int(signed_lots)), config.MAX_ORDER_LOTS),
         "side": "buy" if signed_lots > 0 else "sell", "order_type": "limit_order",
         "limit_price": str(price), "time_in_force": "ioc", "reduce_only": reduce_only,
         "client_order_id": f"ap-{tag}-{uuid.uuid4().hex[:10]}"}
    return o


def stop_order_for(symbol, side, lots, stop_price):
    """A Night Plan leg: a market order that Delta holds until the mark price crosses stop_price."""
    return {"product_symbol": symbol, "size": min(int(lots), config.MAX_ORDER_LOTS), "side": side,
            "order_type": "market_order", "stop_order_type": "stop_loss_order",
            "stop_price": str(stop_price), "stop_trigger_method": "mark_price", "reduce_only": False,
            "client_order_id": f"ap-np-{uuid.uuid4().hex[:10]}"}


def implied_move(chain, hours):
    """What Delta's own options price in: 2 standard deviations from the nearest ATM implied vol."""
    opts = [i for i in chain.values() if i["kind"] == "call" and i["iv"] > 0
            and i["expiry"] > time.time() + hours * 3600]
    if not opts:
        return None
    atm = min(opts, key=lambda i: (i["expiry"], abs(i["strike"] - i["spot"])))
    return 2 * atm["iv"] * (hours / 8760) ** 0.5


def analyse(sc: Scenario):
    now = time.time()
    wake = next_wake(sc.wake, now)
    budget = sc.budget_inr / config.INR_PER_USD
    chains = load_chains([p.symbol for p in sc.positions])
    preds = {u: predict_for(u, sc, now, wake) for u in chains}
    shocks = {u: sc.iv_shock if sc.iv_shock is not None else preds[u]["iv_shock_default"] for u in chains}
    legs = {u: legs_for(u, c, sc.positions) for u, c in chains.items()}
    # split the budget across underlyings in proportion to their risk (worst cases are added)
    worst = {}
    for u, c in chains.items():
        spot = next(iter(c.values()))["spot"]
        g = risk.grid(spot, preds[u]["up"], preds[u]["down"], shocks[u], now, wake)
        worst[u] = risk.worst_loss(risk.book_pnl(legs[u], g, spot, now))
    total = sum(worst.values())
    out = []
    for u, c in chains.items():
        share = budget * (worst[u] / total) if total > budget else budget
        a = risk.assess(legs[u], c, preds[u], shocks[u], now, wake, share)
        out.append({"underlying": u, "prediction": preds[u], "iv_shock": shocks[u],
                    "assessment": a, "budget_usd": share,
                    "implied_move": implied_move(c, (wake - now) / 3600)})
    return now, wake, budget, out


def to_json(x):
    if isinstance(x, dict):
        return {k: to_json(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [to_json(v) for v in x]
    if hasattr(x, "tolist"):
        return x.tolist()
    return x


# ---------- API ----------

@app.get("/api/status")
def status():
    report = model.train()["report"] if STATE["ready"] else None
    spots = {}
    for u in config.UNDERLYINGS:
        try:
            t = delta._get(f"/v2/tickers/{u}USD", ttl=10)
            spots[u] = float(t.get("mark_price") or t.get("spot_price") or 0)
        except Exception:  # noqa: BLE001 - the strip just shows the price as unavailable
            pass
    return {**STATE, "model": report, "inr_per_usd": config.INR_PER_USD, "spots": spots, "spots_at": time.time(),
            "last_order": LAST_ORDER or None, "testnet": "testnet" in config.TRADE_URL,
            "market_url": config.MARKET_URL, "trade_url": config.TRADE_URL,
            "has_key": bool(config.API_KEY), "can_send": config.CAN_SEND,
            "llm": bool(config.LLM_API_KEY), "upcoming_events": model.events_between(time.time(), time.time() + 45 * 86400)}


@app.get("/api/chain/{underlying}")
def get_chain(underlying: str):
    if underlying not in config.UNDERLYINGS:
        raise HTTPException(404, "BTC or ETH only")
    c = delta.chain(underlying)
    spot = next(iter(c.values()))["spot"]
    rows = [i for i in c.values() if i["kind"] == "perp"
            or (abs(i["strike"] / spot - 1) < 0.15 and i["expiry"] > time.time() + 3600)]
    rows.sort(key=lambda i: (i["kind"] != "perp", i["expiry"] or 0, i["strike"], i["kind"]))
    return {"spot": spot, "instruments": rows}


@app.get("/api/account")
def account():
    if not config.API_KEY:
        return {"connected": False, "reason": "No API key configured on the server"}
    if not config.SHOW_ACCOUNT:
        return {"connected": False, "reason": "Account view is hidden for a non-testnet key"}
    try:
        return {"connected": True, "testnet": config.IS_TESTNET, **delta.account()}
    except delta.DeltaError as e:
        return {"connected": False, "reason": str(e)}


@app.post("/api/away")
def away(sc: Scenario):
    need_model()
    kept, skipped = keep_live(sc.positions)
    sc = sc.model_copy(update={"positions": kept})
    now, wake, budget, out = analyse(sc)
    for u in out:
        a = u["assessment"]
        if a["hedge"] and a["action"] == "HEDGE":
            a["hedge"]["plan_id"] = make_plan("hedge", [
                order_for(l["symbol"], l["lots"], l["price"], False, "hdg") for l in a["hedge"]["legs"]])
        if a["resize"] and a["action"] in ("HEDGE", "RESIZE"):
            a["resize"]["plan_id"] = make_plan("resize", [
                order_for(l["symbol"], l["lots"], l["price"], True, "red") for l in a["resize"]["legs"]])
        if a.get("night_plan") and a["action"] == "HEDGE":
            a["night_plan"]["plan_id"] = make_plan("night plan", [
                stop_order_for(l["symbol"], l["side"], l["lots"], l["stop_price"]) for l in a["night_plan"]["legs"]])
    text, source = explain.explain(out, budget)
    if skipped:
        text = f"Left out (not listed on Delta right now): {', '.join(skipped)}. " + text
    session = sc.session_id or uuid.uuid4().hex
    chains = load_chains([p.symbol for p in sc.positions])
    marks = {p.symbol: next(c[p.symbol] for c in chains.values() if p.symbol in c) for p in sc.positions}
    armed = {"armed_at": now, "wake": wake, "scenario": sc.model_dump(), "marks": marks,
             "explanation": text, "log": [{"time": now, "text": text}], "hedges": []}
    if len(ARMED) > 500:
        ARMED.clear()
    ARMED[session] = armed
    latest_armed[:] = [session]
    return to_json({"session_id": session, "now": now, "wake": wake, "budget_usd": budget,
                    "results": out, "explanation": text, "explanation_source": source,
                    "skipped": skipped, "positions": [p.model_dump() for p in kept]})


@app.post("/api/execute")
def execute(req: Execute, session_id: str = ""):
    plan = PLANS.get(req.plan_id)
    if not plan:
        raise HTTPException(404, "That plan expired. Run Away Mode again.")
    if time.time() - plan["created"] > 600:
        raise HTTPException(409, "Prices are more than 10 minutes old. Run Away Mode again.")
    if plan["sent"]:
        raise HTTPException(409, "These orders were already submitted")
    results = []
    if config.CAN_SEND:
        # All or nothing: map, price and fund-check every leg before sending any, so a hedge
        # is never left half placed.
        try:
            prepared = [delta.prepare_order(o) for o in plan["orders"]]
            need = sum(c for _, _, c in prepared)
            have = delta.available_usd() if need else 0.0
            if need > have:
                raise delta.DeltaError(f"These orders need about ${need:,.2f} of premium but the account has "
                                       f"${have:,.2f} available. Nothing was sent: add demo funds or lower the lots.")
        except delta.DeltaError as e:
            return {"results": [{"mode": "testnet", "ok": False, "error": str(e), "request": delta.dry_request(o)}
                                for o in plan["orders"]]}
        plan["sent"] = True
        for o, (payload, note, _) in zip(plan["orders"], prepared):
            try:
                sent = delta.send_order(payload, note)
                plan.setdefault("placed", []).append((sent["order_id"], sent["product_id"]))
                results.append({"mode": "testnet", "ok": True, **sent})
                LAST_ORDER.update(id=sent["order_id"], kind=plan["kind"], symbol=payload.get("product_symbol"), time=time.time())
            except delta.DeltaError as e:
                results.append({"mode": "testnet", "ok": False, "error": str(e), "request": delta.dry_request(payload)})
    else:
        plan["sent"] = True
        for o in plan["orders"]:
            results.append({"mode": "dry-run", "ok": True, "request": delta.dry_request(o)})
    s = ARMED.get(session_id)
    if s:
        summary = ", ".join(f"{o['side']} {o['size']} {o['product_symbol']}" for o in plan["orders"])
        mode = "sent to testnet" if config.CAN_SEND else "prepared (dry run)"
        s["log"].append({"time": time.time(), "text": f"{plan['kind'].title()} {mode}: {summary}"})
        if plan["kind"] == "hedge" and all(r["ok"] for r in results):
            s["hedges"] += plan["orders"]
        if plan["kind"] == "night plan" and any(r["ok"] for r in results):
            s.setdefault("night_plans", []).append(req.plan_id)
    return {"results": results}


def gate(sig: Signal):
    now = time.time()
    wake = next_wake(sig.wake, now)
    chains = load_chains([p.symbol for p in sig.positions] + [sig.symbol])
    und = next(u for u, c in chains.items() if sig.symbol in c)
    chain = chains[und]
    pred = predict_for(und, sig, now, wake)
    shock = sig.iv_shock if sig.iv_shock is not None else pred["iv_shock_default"]
    budget = sig.budget_inr / config.INR_PER_USD
    lots = sig.lots if sig.side == "buy" else -sig.lots
    res = risk.gate_order(legs_for(und, chain, sig.positions), chain[sig.symbol], lots, chain, pred,
                          shock, now, wake, budget, sig.approval_lots)
    if res["lots"]:
        ins = chain[sig.symbol]
        price = (ins["ask"] if lots > 0 else ins["bid"]) or ins["mark"]
        held = sum(p.lots for p in sig.positions if p.symbol == sig.symbol)
        reducing = held * lots < 0 and res["lots"] <= abs(held)
        order = order_for(sig.symbol, res["lots"] if lots > 0 else -res["lots"], price, reducing, "bot")
        res["order"] = order
        res["plan_id"] = make_plan("bot order", [order])
    elif res["verdict"] == "HOLD":
        ins = chain[sig.symbol]
        price = (ins["ask"] if lots > 0 else ins["bid"]) or ins["mark"]
        res["plan_id"] = make_plan("approved bot order", [order_for(sig.symbol, lots, price, False, "bot")])
    return res


@app.post("/api/signal")
def signal(sig: Signal):
    need_model()
    res = gate(sig)
    s = ARMED.get(sig.session_id)
    if s:
        s["log"].append({"time": time.time(), "text": f"Bot wanted to {sig.side} {sig.lots} {sig.symbol}: "
                         f"{res['verdict']} ({res['reason']})"})
    return to_json(res)


@app.post("/api/webhook/tradingview")
async def webhook(request: Request):
    """TradingView alert body: {"secret": "...", "symbol": "...", "side": "buy", "lots": 10}.
    Checked against the most recently armed Away Mode."""
    need_model()
    try:
        body = await request.json()
    except ValueError:
        raise HTTPException(400, "Body must be JSON")
    if not isinstance(body, dict) or not hmac.compare_digest(str(body.get("secret", "")).encode(),
                                                              config.WEBHOOK_SECRET.encode()):
        raise HTTPException(401, "Wrong webhook secret")
    if not latest_armed or latest_armed[0] not in ARMED:
        raise HTTPException(409, "Arm Away Mode on the web page first")
    sid = latest_armed[0]
    sc = ARMED[sid]["scenario"]
    res = signal(Signal(**{**sc, "session_id": sid}, symbol=body.get("symbol"), side=body.get("side"),
                        lots=body.get("lots")))
    if res.get("plan_id") and res["verdict"] in ("ALLOW", "CAP"):
        res["execution"] = execute(Execute(plan_id=res["plan_id"]), sid)["results"]
    return res


@app.post("/api/cancel")
def cancel(req: Execute, session_id: str = ""):
    """Take a placed Night Plan off Delta."""
    plan = PLANS.get(req.plan_id)
    if not plan or not plan.get("placed"):
        raise HTTPException(404, "Nothing from that plan is resting on Delta")
    out = []
    for oid, pid in plan["placed"]:
        try:
            delta.cancel_order(oid, pid)
            out.append({"order_id": oid, "ok": True})
        except delta.DeltaError as e:
            out.append({"order_id": oid, "ok": False, "error": str(e)})
    plan["placed"] = [p for p, r in zip(plan["placed"], out) if not r["ok"]]
    s = ARMED.get(session_id)
    if s:
        done = ", ".join(str(r["order_id"]) for r in out if r["ok"])
        s["log"].append({"time": time.time(), "text": f"Night Plan cancelled on Delta: orders {done}"})
    return {"results": out}


@app.get("/api/brief/{session_id}")
def brief(session_id: str):
    s = ARMED.get(session_id)
    if not s:
        raise HTTPException(404, "Arm Away Mode first (sessions reset when the server restarts)")
    positions = s["scenario"]["positions"]
    chains = load_chains([p["symbol"] for p in positions])
    legs, pnl = [], 0.0
    for p in positions:
        then = s["marks"][p["symbol"]]
        cur = next(c[p["symbol"]] for c in chains.values() if p["symbol"] in c)
        leg = (cur["mark"] - then["mark"]) * cur["contract_value"] * p["lots"]
        pnl += leg
        legs.append({"symbol": p["symbol"], "lots": p["lots"], "mark_then": then["mark"],
                     "mark_now": cur["mark"], "spot_then": then["spot"], "spot_now": cur["spot"],
                     "pnl_usd": leg})
    hedge_pnl = 0.0
    for o in s["hedges"]:
        und = o["product_symbol"].split("-")[1]
        cur = delta.chain(und).get(o["product_symbol"])
        if cur:
            sign = 1 if o["side"] == "buy" else -1
            hedge_pnl += sign * o["size"] * cur["contract_value"] * (cur["mark"] - float(o["limit_price"]))
    night = []
    for pid in s.get("night_plans", []):
        for oid, _ in PLANS.get(pid, {}).get("placed", []):
            try:
                night.append({"order_id": oid, **delta.order_status(oid)})
            except delta.DeltaError as e:
                night.append({"order_id": oid, "error": str(e)})
    return {"armed_at": s["armed_at"], "now": time.time(), "legs": legs, "pnl_usd": pnl,
            "hedge_pnl_usd": hedge_pnl, "log": s["log"], "night_plan": night}


@app.post("/api/replay")
def replay_night(req: Replay):
    need_model()
    budget = req.budget_inr / config.INR_PER_USD
    out = replay.night(req.underlying, req.date, req.sleep, req.wake, budget,
                       req.call_strike, req.put_strike, req.lots)
    out["explanation"], out["explanation_source"] = explain.explain(
        [{"underlying": req.underlying, "prediction": out["prediction"], "assessment": out["assessment"]}], budget)
    out["budget_usd"] = budget
    return to_json(out)


@app.post("/api/backtest")
def backtest(req: Backtest):
    need_model()
    return replay.backtest(req.underlying, req.nights, req.otm_pct / 100,
                           req.budget_inr / config.INR_PER_USD, req.lots)


app.mount("/static", StaticFiles(directory=config.ROOT / "static"), name="static")


@app.get("/api/subscribe_smart")
def subscribe_smart(budget: float = 10000.0, id: int | None = None):
    """Every Marketplace strategy checked against its own live trades, ranked; or one strategy if id is given."""
    try:
        rep = marketplace.report(max(100.0, min(budget, 1e8)))
    except delta.DeltaError as e:
        raise HTTPException(503, str(e))
    if id is not None:
        row = next((r for r in rep["rows"] if r["id"] == id), None)
        if not row:
            raise HTTPException(404, "No such strategy")
        return {**{k: v for k, v in rep.items() if k != "rows"}, "row": row}
    return rep


class WatchIn(BaseModel):
    strategy_id: int
    amount_inr: float = Field(gt=0, le=1e8)
    budget_inr: float = Field(gt=0, le=1e8)
    joined: float | None = None          # unix time; a past date replays the watch on real trades
    plan: str = "parts"


@app.post("/api/watch")
def watch_add(w: WatchIn):
    joined = w.joined or time.time()
    if joined > time.time() + 60 or joined < time.time() - 400 * 86400:
        raise HTTPException(400, "Joined date must be within the last 400 days")
    try:
        return marketplace.add_watch(w.strategy_id, w.amount_inr, w.budget_inr, joined, w.plan)
    except delta.DeltaError as e:
        raise HTTPException(503, str(e))


@app.get("/api/watch")
def watch_list():
    try:
        return {"watch": marketplace.list_watch()}
    except delta.DeltaError as e:
        raise HTTPException(503, str(e))


@app.post("/api/watch/{wid}/remove")
def watch_remove(wid: str):
    marketplace.remove_watch(wid)
    return {"ok": True}


@app.get("/")
def index():
    return FileResponse(config.ROOT / "static" / "index.html")
