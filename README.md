# Autopilot: a risk guard for Delta traders

**Team Pengus · Delta Exchange × Techfest IIT Bombay, Round 2**
Live app: **https://13-207-111-14.sslip.io** (orders go to Delta testnet) · Code: https://github.com/disvid/deltaexchange

Delta traders take two risks with no tool to judge them. **Picking an Algo Marketplace strategy:** the page ranks by the last 7 days, yet on Delta's own figures (17 Dec 2026) subscribers are down in total on **10 of 15** strategies, 13 earn under half their backtest, and none is a clean buy today. **Holding F&O positions overnight:** nobody says how much you could lose by morning, or the cheapest way to cap it. Autopilot covers both as one journey, built only on Delta's public and signed APIs.

## The journey: four steps, one answer each

| Step | The trader | Autopilot answers |
|---|---|---|
| **1 · Pick a strategy** | Browses the Marketplace (in the app, or on delta.exchange with our badge) | A verdict from its **own live trades** (*Subscribe*, *Join in parts*, *Wait*, *Avoid for now*) and **how much to put in**. After joining, a watch flags the day it leaves its normal range. |
| **2 · Tonight's positions** | Adds or imports positions, sets a ₹ loss limit and wake time | Adds a followed strategy's open trade, scaled to their amount. |
| **3 · Protect the night** | Presses *Check tonight's risk* | Worst plausible loss vs budget and the cheapest fix: a **Night Plan** (stop orders resting on Delta), an **option hedge**, a reduce-only close, or a pause. One button places it on testnet. |
| **4 · Morning brief** | Opens the app | What moved, what fired on Delta, and each followed strategy: *normal, hold* or *outside its range, pause or exit*. |

Each screen gives one answer and one button, with the evidence a click away. Tools: **Bot gateway**, **Replay a real night**, **For Delta**; **Judge mode** replays every step on saved data.

## How it works

- **Overnight move model:** gradient-boosted quantile regression for the largest rise and fall until wake-up, trained on Delta candles, conformal-calibrated on a later period, tested on a still later one. FOMC/CPI nights widen the range by a factor measured on past events; Delta's option-implied move is a cross-check.
- **Protection search:** reprices every leg over price × implied volatility × time. Night Plans are tested on a steady move, a whipsaw and a 1.5% gap; when a jump is likely, options win, since a stop cannot stop a gap. If unsure, it only pauses.
- **Subscribe Guard:** daily P&L from `/v2/strategies` and `/v2/strategies/trades` (no key). 3,000 simulated months (5-day block bootstrap) size the stake so a 1-in-20 bad month fits the trader's limit. Under 60 days live: *Wait*; losing or under 10%/yr: *Avoid*; after a hot run, if 40% of 30-day joins lost, or if flat for the last 90 days: *Join in parts*. The watch builds "normal" only from days before the join, so replays never peek ahead.
- **Bot gateway:** each TradingView order is allowed, capped, held or blocked against tonight's budget. Explanations are written from the computed numbers; an optional LLM only rewords.

## Evidence (reproducible in the app)

| Check | Result |
|---|---|
| Model, 18,174 unseen windows | 95.3% / 94.6% coverage for a 95% target; range 5–7% tighter than a volatility-only rule |
| Testnet orders | Hedges and Night Plan stops placed and cancelled from the app |
| Watch: ETH Consistent Strangles, ₹30,000 from 18 Oct | Flagged on 25 Oct at −₹651; holding on reached −₹8,451 |
| Replay, FOMC night 9 Dec | Loss cut from −₹1,723 to −₹849 with the hedge |
| Backtest, BTC strangle, 180 nights, ₹20,000 budget | Max drawdown ₹18,516 vs ₹37,735 for as many random nights (modelled option prices) |

## Value for Delta

- **Keeps Marketplace money on Delta.** 2,428 traders copy $825k; 35% sit in strategies whose subscribers are down $42,452 combined (Delta's figures). Losers leave; right-sizing and early warnings keep them.
- **Turns overnight fear into orders on Delta.** Stops pay fees when they fire, hedges are bought from Delta's book, and positions stay open overnight. *For Delta* sizes the fee revenue with adjustable assumptions.
- **Easy to ship.** Python on existing endpoints, a small model retrained in seconds, no database or GPU. Protection lives on Delta, so it holds even if Autopilot is offline.

## Guardrails and limits

A person presses the button for every order; the server sends only plans it built, once, within 10 minutes, and a multi-leg plan only if every leg is ready and funded. One night in twenty moves past a 95% range, so the loss at twice the move is shown; stops can slip on a gap. Verdicts are past evidence, not a forecast.

## Run it

```powershell
.\run.ps1             # creates .venv, installs, starts http://localhost:8000
python -m pytest -q   # 18 tests
```

`.env`: testnet `DELTA_API_KEY`/`DELTA_API_SECRET` (Read + Trading), `DRY_RUN=false`, `WEBHOOK_SECRET`; data needs no key. Extension: Load unpacked → `extension/`. Server: `deploy/AWS_MUMBAI.md`.
