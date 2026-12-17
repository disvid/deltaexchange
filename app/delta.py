"""Thin Delta Exchange India REST client: public market data, signed account and order calls."""
import hashlib
import hmac
import json
import time
from datetime import datetime, timezone

import numpy as np
import requests

from . import config

_session = requests.Session()
_session.headers.update({"User-Agent": "delta-autopilot/1.0", "Accept": "application/json"})
_cache: dict = {}


class DeltaError(Exception):
    pass


def _get(path, params=None, base=None, ttl=0):
    base = base or config.MARKET_URL
    key = (base, path, tuple(sorted((params or {}).items())))
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < ttl:
        return hit[1]
    try:
        r = _session.get(base + path, params=params, timeout=20)
        body = r.json()
    except (requests.RequestException, ValueError) as e:
        if hit:  # serve the last good answer if Delta is briefly unreachable
            return hit[1]
        raise DeltaError(f"Delta API unreachable: {e}") from e
    if not body.get("success"):
        raise DeltaError(f"Delta API error on {path}: {body.get('error')}")
    if ttl:
        if len(_cache) > 500:
            _cache.clear()
        _cache[key] = (time.time(), body["result"])
    return body["result"]


# ---------- market data ----------

def parse_expiry(symbol):
    """C-ETH-1840-181126 -> 18 Nov 2026 12:00 UTC (17:30 IST)."""
    d = symbol.split("-")[-1]
    return datetime(2000 + int(d[4:6]), int(d[2:4]), int(d[0:2]), 12, tzinfo=timezone.utc).timestamp()


def _f(x, default=0.0):
    try:
        return float(x)
    except (TypeError, ValueError):
        return default


def _instrument(t):
    q = t.get("quotes") or {}
    kind = {"call_options": "call", "put_options": "put", "perpetual_futures": "perp"}.get(t.get("contract_type"))
    if not kind:
        return None
    sym = t["symbol"]
    return {
        "symbol": sym,
        "kind": kind,
        "underlying": t.get("underlying_asset_symbol") or sym[:3],
        "strike": _f(t.get("strike_price")),
        "expiry": parse_expiry(sym) if kind != "perp" else None,
        "contract_value": _f(t.get("contract_value"), 0.001),
        "spot": _f(t.get("spot_price")),
        "mark": _f(t.get("mark_price")),
        "bid": _f(q.get("best_bid")),
        "ask": _f(q.get("best_ask")),
        "bid_size": _f(q.get("bid_size")),
        "ask_size": _f(q.get("ask_size")),
        "iv": _f(t.get("mark_vol") or q.get("mark_iv")),
    }


def chain(underlying):
    """Live option chain plus the perpetual for one underlying, keyed by symbol."""
    opts = _get("/v2/tickers", {"contract_types": "call_options,put_options",
                                "underlying_asset_symbols": underlying}, ttl=10)
    perp = _get(f"/v2/tickers/{underlying}USD", ttl=10)
    out = {}
    for t in [*opts, perp]:
        i = _instrument(t)
        if i and i["spot"] > 0:
            out[i["symbol"]] = i
    return out


def candles(symbol, start, end, resolution="1h"):
    """OHLC candles oldest-first as an (n, 5) array of time, open, high, low, close."""
    step = {"5m": 300, "15m": 900, "1h": 3600}[resolution]
    rows, lo = {}, int(start)
    while lo < end:
        hi = int(min(end, lo + step * 1900))
        for c in _get("/v2/history/candles",
                      {"resolution": resolution, "symbol": symbol, "start": lo, "end": hi}, ttl=60):
            rows[c["time"]] = (c["time"], c["open"], c["high"], c["low"], c["close"])
        lo = hi + 1
    return np.array([rows[k] for k in sorted(rows)], dtype=float).reshape(-1, 5)


# ---------- signed requests ----------

def sign(method, path, query="", body="", timestamp=None):
    ts = str(timestamp or int(time.time()))
    msg = method + ts + path + query + body
    sig = hmac.new(config.API_SECRET.encode(), msg.encode(), hashlib.sha256).hexdigest()
    return ts, sig


def signed(method, path, payload=None, base=None):
    if not (config.API_KEY and config.API_SECRET):
        raise DeltaError("No API key configured")
    body = json.dumps(payload, separators=(",", ":")) if payload else ""
    ts, sig = sign(method, path, "", body)
    headers = {"api-key": config.API_KEY, "timestamp": ts, "signature": sig,
               "Content-Type": "application/json"}
    try:
        r = _session.request(method, (base or config.TRADE_URL) + path, data=body or None,
                             headers=headers, timeout=20)
        out = r.json()
    except (requests.RequestException, ValueError) as e:
        raise DeltaError(f"Delta request failed: {e}") from e
    if not out.get("success"):
        raise DeltaError(f"Delta rejected the request: {out.get('error')}")
    return out


def dry_request(payload, path="/v2/orders"):
    """The exact request that would be sent, with the key masked."""
    body = json.dumps(payload, separators=(",", ":"))
    ts, sig = sign("POST", path, "", body) if config.API_SECRET else (str(int(time.time())), None)
    return {
        "method": "POST",
        "url": config.TRADE_URL + path,
        "headers": {
            "api-key": config.API_KEY[:4] + "..." if config.API_KEY else "(no key configured)",
            "timestamp": ts,
            "signature": sig[:16] + "..." if sig else "(no secret configured)",
        },
        "body": payload,
    }


def trade_symbol(order):
    """Testnet lists fewer contracts than production: map to the same or nearest one."""
    sym = order["product_symbol"]
    try:
        p = _get(f"/v2/products/{sym}", base=config.TRADE_URL, ttl=60)
        if p.get("state") == "live":
            return sym, None
    except DeltaError:
        pass
    parts = sym.split("-")
    if len(parts) != 4:
        raise DeltaError(f"{sym} is not listed on the testnet")
    cp, und, strike, exp = parts
    live = _get("/v2/tickers", {"contract_types": "call_options" if cp == "C" else "put_options",
                                "underlying_asset_symbols": und}, base=config.TRADE_URL, ttl=30)
    want_k, want_t = float(strike), parse_expiry(sym)
    # Only a close substitute keeps the hedge a hedge: strike within 3%, expiry within 3 days.
    # ...and never an earlier expiry: a wing that expires before the position gives no protection.
    near = [t for t in live if abs(_f(t.get("strike_price")) / want_k - 1) <= 0.03
            and want_t <= parse_expiry(t["symbol"]) <= want_t + 3 * 86400]
    if not near:
        raise DeltaError(f"{sym} is not on testnet and no {und} {'call' if cp == 'C' else 'put'} within 3% "
                         f"of that strike, expiring up to 3 days after it, is listed, so nothing was sent")
    best = min(near, key=lambda t: (abs(_f(t["strike_price"]) - want_k), abs(parse_expiry(t["symbol"]) - want_t)))
    return best["symbol"], f"{sym} is not on testnet, used nearest contract {best['symbol']}"


def prepare_order(order):
    """Map one order to a testnet contract and price it from the testnet book, without sending."""
    sym, note = trade_symbol(order)
    if order.get("stop_order_type"):  # a stop order rests on Delta untouched until its trigger
        return {**order, "product_symbol": sym}, note, 0.0
    t = _get(f"/v2/tickers/{sym}", base=config.TRADE_URL)
    q = t.get("quotes") or {}
    price = q.get("best_ask") if order["side"] == "buy" else q.get("best_bid")
    payload = {**order, "product_symbol": sym}
    if price:
        payload["limit_price"] = str(price)
    else:  # empty testnet book: rest the order at mark price instead of cancelling it
        tick = _f(t.get("tick_size"), 0.1)
        payload["limit_price"] = str(round(round(_f(t.get("mark_price")) / tick) * tick, 4))
        payload["time_in_force"] = "gtc"
    live_px = _f(order.get("limit_price"))
    if order["side"] == "buy" and live_px > 0 and _f(payload["limit_price"]) > 2 * live_px + 1:
        raise DeltaError(f"Testnet asks {payload['limit_price']} for {sym}, more than twice Delta's live price "
                         f"{order['limit_price']}, so nothing was sent")
    cost = _f(payload["limit_price"]) * _f(t.get("contract_value"), 0.001) * payload["size"]
    return payload, note, (cost if order["side"] == "buy" else 0.0)


def send_order(payload, note=None):
    res = signed("POST", "/v2/orders", payload)["result"]
    return {"sent": payload, "note": note, "order_id": res.get("id"), "state": res.get("state"),
            "unfilled_size": res.get("unfilled_size"), "product_id": res.get("product_id")}


def cancel_order(order_id, product_id):
    return signed("DELETE", "/v2/orders", {"id": order_id, "product_id": product_id})["result"]


def order_status(order_id):
    r = signed("GET", f"/v2/orders/{order_id}")["result"]
    return {"state": r.get("state"), "side": r.get("side"), "size": r.get("size"),
            "unfilled_size": r.get("unfilled_size"), "stop_price": r.get("stop_price"),
            "average_fill_price": r.get("average_fill_price")}


def available_usd():
    bal = signed("GET", "/v2/wallet/balances")["result"]
    return sum(_f(b.get("available_balance")) for b in bal if b.get("asset_symbol") in ("USD", "USDT"))


def place_order(order):
    payload, note, _ = prepare_order(order)
    return send_order(payload, note)


def account():
    bal = signed("GET", "/v2/wallet/balances")
    pos = signed("GET", "/v2/positions/margined")["result"]
    return {
        "net_equity": (bal.get("meta") or {}).get("net_equity"),
        "balances": [{"asset": b.get("asset_symbol"), "balance": b.get("balance"),
                      "available": b.get("available_balance")}
                     for b in bal["result"] if _f(b.get("balance")) != 0],
        "positions": [{"symbol": p.get("product_symbol"), "lots": int(_f(p.get("size"))),
                       "entry_price": p.get("entry_price")} for p in pos if _f(p.get("size")) != 0],
    }
