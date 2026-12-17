# Autopilot: a risk guard for Delta traders, before you subscribe and while you sleep

**Team Pengus · Delta Exchange × Techfest, Round 2** · Live app: https://delta-autopilot.onrender.com · Repo: https://github.com/disvid/deltaexchange

Two risks on Delta have no tool to judge them. **Subscribing to an Algo Marketplace strategy:** the page ranks by 7 days and shows backtests, while on 17 Dec 2026 Delta's own figures had subscribers down in total on **10 of 15** strategies (four of them made money live). **Holding F&O positions overnight:** nobody says how much you could lose by morning. Autopilot covers both in one journey, on Delta's public and signed APIs.

## The journey

| Step | Trader does | Autopilot does |
|---|---|---|
| 1 · Pick a strategy | Opens the Marketplace (in the app, or on delta.exchange via the extension badge) | Checks each strategy against its **own live trades**: backtest vs live, subscribers' real P&L, how often a 30-day join lost money, hot-run warning, overnight exposure. Verdict (*Subscribe / Join in 3 parts / Wait / Avoid*) and **how much to put in** for the trader's budget. An after-join watch flags when it leaves its normal range. |
| 2 · Tonight's positions | Adds or imports positions, sets a ₹ loss budget and wake time | Adds the followed strategy's open trade, scaled to the trader's amount. |
| 3 · Protect the night | Presses *Arm Away Mode* | Predicts the 95% overnight move, reprices every leg, and picks the cheapest protection inside the budget: a **Night Plan** (stop orders resting on Delta, ₹0 unless the price moves), an **option hedge** from the live book, a reduce-only close, or a pause. One click places it on Delta testnet. |
| 4 · Morning brief | Opens the app | What moved, what fired, and each followed strategy's status: *normal, hold* / *outside its range, pause the next part* / *past your budget, exit*. |

Every screen leads with a short answer; the reasons sit one click away under **Why?**. Changing a position, budget, wake time or scenario changes the result.

## How it works

- **Overnight model:** gradient-boosted quantile regression for the largest rise and fall until wake-up (scaled by volatility × √hours), conformal-calibrated on a later slice and tested on a still later one. FOMC/CPI widen the range by a factor measured from past events. Delta's option-implied move is shown as a cross-check. On unseen data (about 5 months): 95.2% / 94.5% coverage for a 95% target, and a 5–7% tighter range than a volatility-only rule.
- **Protection search:** reprices every leg over price × IV × time. The option hedge buys the cheapest wings from the live book beyond the short strikes (thin strikes skipped). The Night Plan is tested for a steady move, a whipsaw and a 1.5% gap; on Fed/CPI nights, or when a gap would break the budget, options are chosen because a stop cannot protect against a jump. If the model is unsure it only pauses.
- **Subscribe Guard:** judges each strategy only on its own live history from `/v2/strategies` and `/v2/strategies/trades`; 3,000 simulated months (5-day block bootstrap) give the size and the "normal range". The watch uses only days before the trader joined, so a replay never peeks ahead.
- **Trading Bot gateway:** a TradingView alert hits a webhook and gets ALLOW, CAP, HOLD or BLOCK before reaching Delta.
- **Explanations** are written from the computed numbers (optional LLM rewrite is checked against them).

## Evidence (all reproducible in the app)

| What | Result |
|---|---|
| Testnet orders | Option hedge and Night Plan stop orders placed and cancelled from the app on Delta testnet |
| Replay, real FOMC night 9 Dec (Delta 5-minute prices) | Loss cut from −₹1,723 to −₹849 |
| Backtest, BTC short strangle, 180 nights, ₹20,000 budget | Max drawdown ₹18,516 vs ₹37,735 for random nights (same count); P&L ₹1,21,117 vs ₹1,02,583 random. Option prices are modelled; the model flags nights better than chance but is no perfect-foresight oracle. |
| Marketplace, 15 strategies live | Subscribers down on 10; e.g. *BTC Intraday Option Scalper* +34% live, subscribers −$408; *SOL Trend Scout* backtest 245%/yr vs +0.8% live |

## Value for Delta

- **Keeps Marketplace money on Delta:** 2,421 subscribers and $823,629 subscribed; 36% sit in strategies whose subscribers are down $42,469 (Delta's figures). Subscribers who lose leave; sizing each subscription and warning early keeps them.
- **Turns overnight fear into orders:** stop orders pay taker fees when they fire and hedges are bought from the book. A 100-lot BTC strangle hedge is about ₹149 in fees. At 1,000 nightly users, 20% of nights flagged and 40% accepted: about ₹43 lakh in fees a year (assumptions; the *For Delta* tab lets you change them).
- **Could Delta ship it?** Python on existing endpoints, one small model retrained in seconds, no database or GPU. The protection lives on Delta as stop orders, so it works even if Autopilot is offline.

## Guardrails and limits

A person clicks to place every order; clients execute only server-built plans, once, within 10 minutes. Orders go only to testnet; a multi-leg plan is sent only if every leg prepares and the balance covers it; a test order priced over 2× Delta's live price is refused. A 95% range means about one night in twenty moves further, so the 2× loss is shown. Night Plan stops can slip on a gap. Marketplace figures are past live evidence, and "timing" is our explanation of the subscriber gap. Away Mode covers BTC/ETH options and perpetuals. Delta only whitelists trading keys from India IPs, so the Render copy runs in **dry run** (it builds and signs orders, sends none); live testnet orders run from a machine in India.

## Run it

```powershell
.\run.ps1          # creates .venv, installs, starts http://localhost:8000
python -m pytest -q
```

`.env`: `DELTA_API_KEY` / `DELTA_API_SECRET` (testnet, Read + Trading), `DRY_RUN=false` to send to testnet, `WEBHOOK_SECRET`, optional `LLM_API_KEY`. Market and Marketplace data need no key. Extension: `chrome://extensions` → Developer mode → Load unpacked → `extension/`.
