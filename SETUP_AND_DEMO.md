# Setup, deployment and demo guide

## 1. Run on your laptop (10 minutes)

1. Install Python 3.12 or newer from python.org, ticking **Add to PATH**.
2. Open PowerShell inside the `delta-autopilot` folder.
3. Run `.\run.ps1`. It creates the environment, installs packages and starts the app.
4. Open http://localhost:8000. Wait for the **Model ready** badge (first run downloads candles).

If PowerShell blocks the script: `powershell -ExecutionPolicy Bypass -File .\run.ps1`

## 2. Add your Delta API key (required by the rules)

1. Go to https://demo.delta.exchange and create a demo (testnet) account.
2. Open its API keys page and create a key with **Read Data** and **Trading**.
3. Delta asks for a whitelisted IP for trading keys. Search "what is my IP" and paste your address. On a new network (hostel, IIT campus) add the new address.
4. Copy the key and secret immediately (the secret is shown once).
5. Open `.env` in Notepad:

```
DELTA_API_KEY=your_key
DELTA_API_SECRET=your_secret
DRY_RUN=false
WEBHOOK_SECRET=any-long-random-text
```

6. Restart the app. The badges should read **API key loaded** and **Orders: Delta testnet**.
7. Click **Import my Delta account**, then arm Away Mode, **Place hedge**, and check the order on demo.delta.exchange.

| Error | Fix |
|---|---|
| `invalid_api_key` | Production key used with testnet, or a typo |
| `ip_not_whitelisted_for_api_key` | Add the IP shown in the error to the key |
| `SignatureExpired` | Windows Settings → Time → **Sync now** |
| `insufficient_margin` | Add demo funds or reduce lots |

Never put `.env` on GitHub (`.gitignore` already excludes it) and never use a real-money trading key.

## 3. Put the code on GitHub

Create an empty **public** repository named `delta-autopilot` on github.com, then:

```powershell
git init
git add .
git commit -m "Delta Autopilot prototype"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/delta-autopilot.git
git push -u origin main
```

Before committing, `git status` must not list `.env`.

## 4. Get the live link

### Option A: Render (stays up when your laptop is off)

1. Sign in at https://render.com with GitHub.
2. **New → Blueprint**, pick your repository. `render.yaml` sets everything.
3. Enter the environment values it asks for. Leave `DRY_RUN=true` here.
4. You get a `https://…onrender.com` link.

The free plan sleeps after about 15 minutes idle and takes about a minute to wake. Open it before judges do, or ping it every 10 minutes with a free uptime monitor. I have not tested hosting outside India: check that the deployed page shows live prices.

### Option B: Your laptop plus a tunnel (live testnet orders, Indian IP)

```powershell
winget install --id Cloudflare.cloudflared
```

With the app running, in a second window:

```powershell
cloudflared tunnel --url http://localhost:8000
```

It prints a public `https://…trycloudflare.com` link. It changes on every restart and works only while the laptop is on.

**Recommended:** submit the Render link; demo from your laptop so real testnet orders go through.

Anyone with the link can use the app, and with `DRY_RUN=false` they can place orders on your demo account (capped by `MAX_ORDER_LOTS`).

## 5. Optional extras

- **LLM wording:** set `LLM_API_KEY` (Anthropic), or set `LLM_BASE_URL` and `LLM_MODEL` to any OpenAI-compatible service. Not tested with a real key.
- **TradingView:** alert webhook URL `https://YOUR_LINK/api/webhook/tradingview`, message:
  `{"secret":"YOUR_SECRET","symbol":"BTCUSD","side":"sell","lots":10}`
  Or test from PowerShell (arm Away Mode first):

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:8000/api/webhook/tradingview -ContentType application/json -Body '{"secret":"YOUR_SECRET","symbol":"BTCUSD","side":"sell","lots":10}'
```

With `DRY_RUN=false`, an allowed webhook order is sent to testnet without a tap.

## 6. The 7-minute demo

| Time | Show | Say |
|---|---|---|
| 0:00 | Title | "You can watch your position all day. Who watches it while you sleep?" |
| 0:45 | Tab 1, short strangle, budget ₹2,000, **Arm** | The ₹ worst case, why the range is that wide, Delta's own implied move as a cross-check |
| 2:00 | **Place hedge** | Real order on testnet; wings only; a person taps |
| 2:45 | Budget to ₹1,00,000, then tick **US CPI** | The decision changes; nothing is scripted |
| 3:30 | Tab 2, sell 500 lots, then buy 5 | Bot is blocked; an exit is allowed |
| 4:15 | Tab 4, replay 17–18 November | Real prices; the call spiked around 4–5 AM |
| 5:30 | Tab 5 | Model report card, backtest, value for Delta |
| 6:30 | Close | "No new infrastructure: market data, order API, a webhook." |

Let a judge pick the budget or contract at least once.

## 7. Questions to prepare for

**Your Round 1 slide showed a loss that night. The replay shows a gain at 8 AM.**
The call jumped from about $4.50 at midnight to about $10.85 around 5 AM, then fell back. Holding to 8 AM made money; anyone stopped out at the spike lost. Autopilot's hedge cost money that night. It is insurance: it caps the bad case and costs premium in the others.

**Slide 3 said hedging only 4 nights beats everything.**
That was perfect foresight, shown as the ceiling. The model does not reach it. Against random choice of as many nights it reduces drawdown; higher return is not shown yet.

**Your slides' ₹ figures differ.** They were marked illustrative. The app computes from live prices.

**Why not a neural network?** About two years of hourly data; boosted quantile trees with conformal calibration are testable and explainable.

**Where is the AI?** The calibrated quantile model decides the risk range; search picks the hedge; an optional LLM only rewords. Keeping the LLM out of decisions is deliberate.

**What if the model is wrong?** The hedge is a bought option, so protection holds for larger moves; the screen shows the 2× stress loss.

**What changed from Round 1?** Away Mode, Morning Brief, bot gateway and replay are built. Subscribe Smart is not, because it needs Delta's subscriber data.

## 8. Before submitting

- [ ] Live link opens in a private window
- [ ] Badges show **Model ready** and **API key loaded**
- [ ] One testnet order seen on demo.delta.exchange
- [ ] Repository is public and has no `.env`
- [ ] README read by the whole team (export to PDF and check it fits 2 pages)
- [ ] Everyone can explain `model.py` and `risk.py`
- [ ] Phone hotspot ready as backup internet; screen recording of the demo saved
