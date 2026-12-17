import time

import numpy as np

from app import marketplace


def _strategy(pnls, sid=1, bt=100.0, subs_pnl=-50.0, start=None, hours=10):
    start = start or time.time() - len(pnls) * 86400
    trades = [{"id": i, "open": start + i * 86400, "close": start + i * 86400 + hours * 3600, "pnl": p, "symbol": "BTCUSD"}
              for i, p in enumerate(pnls)]
    return {"id": sid, "name": f"S{sid}", "tags": [], "creator": "x", "launch": "2026-01-01",
            "stats": {"subscribers": 10, "pnl": str(subs_pnl), "aum": "1000"},
            "backtest": {"annual_pct": bt, "drawdown_pct": 20.0}, "trades": trades}


def test_losing_strategy_is_avoid():
    rng = np.random.default_rng(1)
    r = marketplace.analyse(_strategy(list(rng.normal(-2, 10, 150))))
    assert r["verdict"] == "AVOID" and r["live_pct"] < 0


def test_steady_winner_gets_size_from_budget():
    rng = np.random.default_rng(2)
    r = marketplace.analyse(_strategy(list(rng.normal(3, 4, 200))), budget_inr=8500)
    assert r["verdict"] in ("OK", "STAGGER")
    assert r["max_amount_inr"] > 0 and r["sim"]["dd95"] > 0
    assert any("budget" in x for x in r["reasons"])


def test_new_strategy_waits_and_overnight_detected():
    r = marketplace.analyse(_strategy([5.0] * 40, hours=20))
    assert r["verdict"] == "WAIT"
    assert r["night_share"] > 0.5


def test_strategy_up_but_subscribers_down_is_explained():
    rng = np.random.default_rng(3)
    r = marketplace.analyse(_strategy(list(rng.normal(2, 5, 200)), subs_pnl=-400))
    assert any("joined late or left during a dip" in x for x in r["reasons"])


def _with(monkeypatch, strat, tmp_path):
    monkeypatch.setattr(marketplace, "load", lambda force=False: ({"fetched_at": time.time(), "strategies": [strat]}, "test"))
    monkeypatch.setattr(marketplace, "WATCH_FILE", tmp_path / "w.json")
    marketplace._watch.clear()


def test_watch_flags_unusual_dip_and_skips_next_part(monkeypatch, tmp_path):
    rng = np.random.default_rng(4)
    pnls = list(rng.normal(3, 5, 160)) + [-25.0] * 12          # steady, then a crash after joining
    s = _strategy(pnls)
    _with(monkeypatch, s, tmp_path)
    joined = s["trades"][160]["open"] - 3600
    w = marketplace.add_watch(1, 85000, 5000, joined, "parts")
    assert w["status"] in ("UNUSUAL", "OVER_BUDGET")
    assert any(t["state"] == "skipped" for t in w["tranches"])
    assert w["pnl_inr"] < 0


def test_watch_normal_noise_says_hold(monkeypatch, tmp_path):
    rng = np.random.default_rng(6)
    s = _strategy(list(rng.normal(3, 5, 200)))
    _with(monkeypatch, s, tmp_path)
    w = marketplace.add_watch(1, 85000, 20000, s["trades"][170]["open"], "now")
    assert w["status"] == "NORMAL" and w["action"].startswith("Hold")
    assert len(marketplace.list_watch()) == 1


def test_open_multileg_trade_is_open_and_scaled():
    t = {"trade_id": 9, "pnl": "0", "fills": [
        {"created_at": "2026-12-17T05:50:27Z", "side": "sell", "size": "126", "product_symbol": "C-BTC-61200-181226"},
        {"created_at": "2026-12-17T05:50:28Z", "side": "sell", "size": "126", "product_symbol": "P-BTC-57600-181226"}]}
    c = marketplace._compact(t)
    assert c["close"] is None and c["open_legs"]["C-BTC-61200-181226"] == -126
    closed = marketplace._compact({**t, "fills": t["fills"] + [
        {"created_at": "2026-12-17T09:00:00Z", "side": "buy", "size": "126", "product_symbol": "C-BTC-61200-181226"},
        {"created_at": "2026-12-17T09:00:01Z", "side": "buy", "size": "126", "product_symbol": "P-BTC-57600-181226"}]})
    assert closed["close"] is not None and not closed["open_legs"]


def test_barely_profitable_strategy_is_avoid():
    rng = np.random.default_rng(8)
    pnls = list(rng.normal(0.05, 6, 240))              # roughly flat over 8 months
    pnls[-1] += 30 - sum(pnls)                         # end at +3% on capital (about 4.5% a year)
    r = marketplace.analyse(_strategy(pnls))
    assert r["verdict"] == "AVOID" and r["headline"] == "Barely making money live"


def test_usual_schedule_overnight():
    s = _strategy([5.0] * 30, hours=18)
    u = marketplace._usual_schedule(s["trades"], time.time())
    assert u["overnight"] and 17 <= u["hold_hours"] <= 19 and u["days_since_last"] >= 0


def test_flat_last_90_days_is_join_in_parts():
    # strong first 100 days, then 100 flat days: good over its whole life, but not a clean buy now
    rng = np.random.default_rng(5)
    pnls = list(rng.normal(4, 3, 100)) + list(rng.normal(0, 3, 100))
    r = marketplace.analyse(_strategy(pnls, subs_pnl=50.0))
    assert r["live_annual_pct"] > 10 and r["flat90"]
    assert r["verdict"] == "STAGGER"
    assert r["reasons"][0].startswith("Flat lately")
