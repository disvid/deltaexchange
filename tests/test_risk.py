import time

from app import delta, risk

NOW = time.time()
WAKE = NOW + 8 * 3600
PRED = {"up": 0.03, "down": 0.03, "unsure": []}


def option(kind, strike, iv=0.6, spot=100.0):
    mark = float(risk.bs(spot, strike, 30 * 3600 / risk.YEAR, iv, kind))
    return {"symbol": f"{kind[0].upper()}-BTC-{strike}-X", "kind": kind, "strike": strike, "iv": iv,
            "expiry": NOW + 30 * 3600, "contract_value": 1.0, "spot": spot, "mark": mark,
            "bid": mark * 0.97, "ask": mark * 1.03 + 0.001, "bid_size": 1e6, "ask_size": 1e6}


def chain():
    items = [option("call", k) for k in (101, 102, 103, 104, 105)]
    items += [option("put", k) for k in (99, 98, 97, 96, 95)]
    return {i["symbol"]: i for i in items}


def strangle(c, lots=10):
    return [(c["C-BTC-102-X"], -lots), (c["P-BTC-98-X"], -lots)]


def test_put_call_parity():
    c = float(risk.bs(100, 90, 0.5, 0.5, "call"))
    p = float(risk.bs(100, 90, 0.5, 0.5, "put"))
    assert abs((c - p) - 10) < 1e-6


def test_within_budget_means_no_action():
    c = chain()
    r = risk.assess(strangle(c), c, PRED, 0.2, NOW, WAKE, budget=1e6)
    assert r["action"] == "NO_ACTION"


def test_hedge_respects_budget_and_lowers_stress():
    c = chain()
    naked = risk.assess(strangle(c), c, PRED, 0.2, NOW, WAKE, budget=1e6)["worst_usd"]
    r = risk.assess(strangle(c), c, PRED, 0.2, NOW, WAKE, budget=naked * 0.5)
    assert r["action"] == "HEDGE"
    assert r["hedge"]["worst_usd"] <= naked * 0.5
    assert r["hedge"]["stress_usd"] < r["stress_usd"]


def test_unsure_model_only_pauses():
    c = chain()
    r = risk.assess(strangle(c), c, {**PRED, "unsure": ["odd data"]}, 0.2, NOW, WAKE, budget=1)
    assert r["action"] == "PAUSE"


def test_resize_fits_budget():
    c = chain()
    r = risk.resize_plan(strangle(c), 100, 0.03, 0.03, 0.2, NOW, WAKE, budget=5)
    assert r and r["worst_usd"] <= 5


def test_gate_caps_or_blocks_large_order_and_allows_reduction():
    c = chain()
    legs = strangle(c)
    short = c["C-BTC-102-X"]
    big = risk.gate_order(legs, short, -1000, c, PRED, 0.2, NOW, WAKE, budget=20, approval_lots=100)
    assert big["verdict"] in ("CAP", "BLOCK") and big["lots"] < 1000
    close = risk.gate_order(legs, short, 5, c, PRED, 0.2, NOW, WAKE, budget=1, approval_lots=100)
    assert close["verdict"] == "ALLOW"


def test_expiry_parsing():
    assert delta.parse_expiry("C-ETH-1840-181126") % 86400 == 43200


def test_hedge_never_buys_back_what_you_hold():
    c = chain()
    naked = risk.assess(strangle(c), c, PRED, 0.2, NOW, WAKE, budget=1e6)["worst_usd"]
    r = risk.assess(strangle(c), c, PRED, 0.2, NOW, WAKE, budget=naked * 0.5)
    strikes = {l["symbol"] for l in r["hedge"]["legs"]}
    assert not strikes & {"C-BTC-102-X", "P-BTC-98-X"}
    assert all(c[s]["strike"] > 102 or c[s]["strike"] < 98 for s in strikes)


def test_recommendation_only_when_there_is_a_hedge_to_place():
    c = chain()
    paused = risk.assess(strangle(c), c, {**PRED, "unsure": ["odd data"]}, 0.2, NOW, WAKE, budget=1)
    assert paused["action"] == "PAUSE" and paused["recommend"] is None and paused["night_plan"] is None
    for budget in (1, 5, 50, 500):
        r = risk.assess(strangle(c), c, PRED, 0.2, NOW, WAKE, budget=budget)
        assert (r["recommend"] is not None) == (r["action"] == "HEDGE")
