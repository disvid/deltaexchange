# Autopilot: a risk guard for Delta traders, before you subscribe and while you sleep

**Team Pengus · Delta Exchange × Techfest, Round 2** · live app: *(Render link)* · repo: *(GitHub link)*

Delta's traders take two risks that nothing on Delta helps them judge:
- **Subscribing to an Algo Marketplace strategy.** The page ranks by the last 7 days and shows backtest returns for new strategies. On 17 Dec 2026, Delta's own figures showed subscribers down in total on **10 of 15** strategies, including four strategies that made money live.
- **Holding F&O positions overnight.** Nobody tells you, before bed, how much you could lose by morning.

Autopilot is a layer on top of Delta's existing APIs that handles both, in one journey.

## The journey (one flow, four steps)

| Step | What the trader does | What Autopilot does |
|---|---|---|
| **1 · Pick a strategy** | Opens the Marketplace (in the app, or on delta.exchange with our extension badge) | Checks every strategy against its **own live trades**: backtest vs live, subscribers' real P&L, how often a 30-day join lost money, hot-run warning, overnight exposure. Verdict: *Subscribe / Join in 3 parts / Wait / Avoid*, plus **how much to put in** for the trader's worst-month budget. "Watch it for me" starts the after-join watch. |
| **2 · Tonight's positions** | Adds or imports positions, sets a ₹ loss budget and wake-up time | Shows the followed strategy's **open trade right now**, scaled to the trader's amount, and adds it to tonight's risk with one click. |
| **3 · Protect the night** | Presses *Arm Away Mode* | Predicts the 95% overnight move, reprices every leg, and picks the cheapest protection that meets the budget: a **Night Plan** (stop orders resting on Delta, ₹0 unless the price moves), an **option hedge** from the live book, closing part (reduce-only), or pausing. One click places it on Delta testnet. |
| **4 · Morning brief** | Opens the app | What moved, what fired on Delta, and each followed strategy's status: *normal for it, hold* / *outside its normal range, pause the next part* / *past your budget, exit*. |

Every screen leads with a short answer; the reasons sit one click away under **Why?**, each with its numbers.

## Measured results (17 Dec 2026)

| What | Result |
|---|---|
| Real orders on Delta testnet | Option hedge filled (orders 2182420291, 2182420292); Night Plan stop orders placed, seen in Delta's Stop Orders tab, and cancelled from the app |
| Overnight model, unseen data (≈5 months) | 95.2% / 94.5% coverage (target 95%), 5–7% tighter range than a volatility-only baseline, lower pinball loss |
| Replay, FOMC night 9 Dec (real Delta 5-min prices) | Loss cut from −₹1,723 to −₹849 |
| Backtest, BTC short strangle, 180 nights, ₹20,000 budget | Model-chosen hedging: max drawdown ₹18,516 vs ₹37,735 for random nights (same count); P&L ₹1,21,117 vs ₹1,02,583 random and ₹1,05,598 never hedging. Drawdown lower at 4 of 5 budgets. Option prices are modelled. |
| Marketplace check (15 strategies, live) | Subscribers down in total on 10; e.g. *BTC Intraday Option Scalper* +34% live but subscribers −$408; *SOL Trend Scout* backtest 245%/yr vs +0.8% live in 244 days |
| After-join watch, replayed | On strategies that fell after a join date, the watch flags the day the dip left the strategy's own normal range, and shows what exiting then would have saved |

## How it works

```
Delta public API ─► candles, funding ─► quantile model (95%) ─► overnight move range
Delta option chain ─► reprice legs over price × IV × time ─► protection search
   ├─ Night Plan: stop orders on the perpetual (steady, whipsaw and 1.5% gap cases)
   └─ option hedge (live book) · reduce-only close · pause
Delta Marketplace API (/v2/strategies, /v2/strategies/trades) ─► per-strategy daily P&L
   └─ checks + 3,000 simulated months (5-day block bootstrap) ─► verdict, size, watch
Signed POST /v2/orders (testnet) · web app · Chrome extension on delta.exchange
```

- **Model:** gradient-boosted quantile regression for the largest rise and fall until wake-up (scaled by volatility × √hours), with conformal calibration on a later slice and testing on a still later one. FOMC and CPI widen the range by a factor measured from past event windows; a cross-check against Delta's option-implied move is shown.
- **Night Plan vs hedge:** a stop cannot protect against a jump, so on Fed/CPI nights, when a whipsaw would break the budget, or when a gap through the stop costs more than 2× the budget, it picks the option hedge. Otherwise the Night Plan wins because it costs nothing on a quiet night.
- **Subscribe Guard:** judges each strategy only on its own live history. The watch uses only days *before* the trader joined to define "normal", so a replay never peeks ahead.

| File | Role |
|---|---|
| `app/delta.py` | Delta REST client, HMAC signing, order preparation, stop orders, testnet symbol mapping |
| `app/model.py` · `app/risk.py` | Overnight model · repricing, Night Plan, hedge search, bot gateway |
| `app/marketplace.py` | Subscribe Guard checks, simulation, after-join watch |
| `app/replay.py` · `app/explain.py` · `app/main.py` | Replay and backtest · explanations · FastAPI endpoints |
| `static/` · `extension/` | Web app (plain JS, no build) · Chrome extension: Autopilot panel and Marketplace badges |

## Value for Delta

- **Keeps Marketplace money on Delta.** 2,421 subscribers and $823,629 subscribed; 860 of them (36%) sit in strategies whose subscribers are down $42,469 in total (Delta's figures, 17 Dec). Losing subscribers leave. Subscribe Guard sizes each subscription to the trader's budget, steers new money away from strategies it would not join today, and warns early instead of after a deep drawdown, on Delta's own Marketplace cards.
- **Turns overnight fear into orders.** Each protected night means new orders: stops on the perpetual that pay taker fees when they fire, or option hedges bought from the book. One example hedge (100-lot BTC strangle) is about ₹149 in fees. At 1,000 nightly users, 20% of nights flagged and 40% accepted, that is about ₹43 lakh in fees a year (the adoption rates are assumptions; the *For Delta* tab lets you change them).
- **Could Delta ship it?** Python on Delta's existing public and signed endpoints, one small model retrained in seconds, no database or GPU. The protection is Delta-native (stop orders), so it still works if Autopilot goes offline.

## Guardrails

- A person clicks to place every order. Clients can only execute plans the server built, once, within 10 minutes.
- Orders go only to a testnet URL. Hedges only buy options further out than the short strikes.
- A test order priced more than 2× Delta's live price is refused, and a multi-leg plan is sent only if every leg prepares and the balance covers it.
- Every Marketplace figure is labelled as past live evidence, not a promise.

## Run it

```powershell
.\run.ps1          # creates .venv, installs, starts http://localhost:8000
python -m pytest -q
```

`.env`: `DELTA_API_KEY` / `DELTA_API_SECRET` (testnet, Read + Trading), `DRY_RUN=false` to send to testnet, `WEBHOOK_SECRET`, optional `LLM_API_KEY`. Market and Marketplace data need no key. Delta only allows trading keys from India IPs, so the Render deployment (Singapore) runs in **dry run**: it builds and signs orders but sends nothing. Live testnet orders run from a machine in India.

Extension: `chrome://extensions` → Developer mode → Load unpacked → `extension/`. It adds an Autopilot panel to Delta pages and a verdict badge to every Algo Marketplace card.

## Limitations

- A 95% range means about one night in twenty moves further; the 2× stress loss is shown for that reason.
- Night Plan stops can slip on a gap; the gap case is shown before placing.
- The Marketplace record is per $1,000 of capital; subscriber totals are Delta's own figures, and timing is our explanation of the gap.
- Testnet lists fewer strikes, so an order may go to the nearest contract; the page says when. Replay assumes a 3% half-spread.
- Away Mode covers BTC and ETH options and perpetuals for now.
