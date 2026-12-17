# Delta Autopilot — it watches the hours you don't

**Team Pengus · Delta Exchange × Techfest, Round 2**

F&O traders on Delta leave short options and bots running overnight. Nothing tells them, before bed, how much they could lose by morning. Autopilot does, and acts inside a budget they set.

## The journey

1. **Positions** — load a preset, add live contracts, or import the connected Delta account.
2. **Away Mode** — set a loss budget in ₹ and a wake-up time. The model predicts the 95% up and down move; every leg is repriced over a price × IV grid.
3. **Decision** — *No hedge*, *Hedge* (cheapest further-out wings from the live order book), *Reduce size* (reduce-only) or *Pause*. Each comes with a plain-language reason.
4. **Action** — one tap sends the orders to Delta testnet, or shows the signed request in dry-run mode.
5. **Bot Gateway** — TradingView-style signals are allowed, capped, held for approval or blocked.
6. **Morning Brief** — what moved, what Autopilot did and why. **Replay** runs the whole thing on a past night with real Delta mark prices.

A judge can change positions, lots, budget, wake time, move size, IV jump, Fed/CPI events, bot orders and the replay date, and every number recomputes.

## Run it

Needs Python 3.11 or newer.

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
copy .env.example .env      # add your Delta testnet key
.\.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

Open http://localhost:8000. Market data needs no key. Tests: `python -m pytest` (needs `pip install pytest`).

| Setting | Meaning |
|---|---|
| `DELTA_API_KEY`, `DELTA_API_SECRET` | Testnet key with Read and Trading permission |
| `DRY_RUN` | `true` (default) builds and signs orders without sending. `false` sends to testnet only |
| `WEBHOOK_SECRET` | Required in TradingView alert bodies |
| `LLM_API_KEY` | Optional. An LLM rewords the explanation; output with any new number is rejected |

## How it works

```
Delta public API ─► candles + funding ─► quantile model ─► 95% up/down move
Delta option chain ──────────────────────────┬──────────► reprice legs (price × IV × time)
                                             ▼
                        policy: none → hedge → resize → pause
                                             ▼
                        signed POST /v2/orders (testnet) · web page · webhook
```

| File | Role |
|---|---|
| `app/delta.py` | Delta REST client, HMAC signing, testnet symbol mapping |
| `app/model.py` | Training, calibration, prediction, drivers |
| `app/risk.py` | Scenario repricing, hedge search, resize, bot gateway |
| `app/replay.py` | Past-night replay and hedging backtest |
| `app/explain.py` | Template explanation and guarded LLM wording |
| `app/main.py` | FastAPI endpoints |
| `static/` | Web page, plain JavaScript, no build step |

No database and no new Delta infrastructure: it uses public market data, the order API and a webhook.

## The model

- **Target:** the largest rise and largest fall between now and wake-up, divided by recent volatility × √hours.
- **Learner:** gradient-boosted quantile regression (95%), one model for up and one for down, BTC and ETH pooled.
- **Inputs:** 24h and 7d volatility, intraday range, trend, last 4h move, funding, hours away, time of day, weekend share.
- **Calibration:** conformal offset on a later slice; tested on a still later one. Replays train only on data before the replayed date.
- **Events:** FOMC and CPI widen the range by a factor measured from past event windows.

Unseen data, about five months to 16 Dec 2026 (the app shows live figures on tab 5):

| | Model | Volatility-only baseline |
|---|---|---|
| Coverage, up / down (target 95%) | 95.2% / 94.5% | 95.2% / 94.2% |
| Average bound, up / down | 3.23% / 3.57% | 3.49% / 3.77% |
| Pinball loss, up / down (lower is better) | 0.143 / 0.133 | 0.154 / 0.146 |

So it is as safe as the baseline with a 5–7% tighter range.

**What it does not show yet:** in the 90-night hedging backtest, choosing nights with the model cut drawdown compared with random choice of the same number of nights, but did not reliably earn more. Option prices there are modelled, not historical.

## Guardrails

- Hedges only buy options further out than your short strikes.
- Unsure model (unfamiliar volatility or stale data) means pause new entries only.
- A person taps to place every hedge. Bot orders above a size limit wait for approval.
- Orders are sent only to a testnet URL. Clients can only execute plans the server built, once, within 10 minutes.

## Value for Delta

One example hedge (100-lot BTC strangle, two wings) is 2 orders in and 2 out, about ₹15 lakh of notional and about ₹149 in fees (excluding GST). If 1,000 traders used Away Mode nightly, 20% of nights were flagged and 40% accepted, that is about **1.17 lakh extra orders, ₹4,300 crore notional and ₹43 lakh in fees a year**. The adoption rates are assumptions to test in a pilot; tab 5 lets you change them. Beyond fees: fewer overnight blow-ups for subscribers, and a safe first bot for manual traders.

## Limitations

- The 95% bound means about one night in twenty moves further; the screen shows the 2× stress loss for that reason.
- Testnet lists fewer strikes, so an order may go to the nearest contract; the page says when.
- Worst cases for BTC and ETH are added together, which is conservative.
- Replay assumes a 3% half-spread because past order books are not published.
- "Subscribe Smart" from Round 1 is not part of this prototype.

## Optional: Autopilot button on delta.exchange

`extension/` is a Chrome extension that adds a floating **Autopilot** button to Delta Exchange pages. It reads your account positions through this app, shows the overnight worst case and places the hedge. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → choose the `extension` folder. It is a demo extra; the web app is the prototype.
