# 7-minute demo script and Q&A

Before you start: extension loaded, two tabs open: **delta.exchange/app/algo_marketplace** and the live app **https://13-207-111-14.sslip.io** (Mumbai server, live testnet orders). Clear old watches in the Morning brief. If Delta is slow on stage, **Judge mode** (top right) replays every step on saved data.

## 0:00 – 0:40 · The problem (no screen needed)

"Delta's traders take two risks alone. One: picking an Algo Marketplace strategy. The page ranks by the last 7 days and shows backtest numbers, and on Delta's own figures subscribers are down in total on 10 of 15 strategies today, even on strategies that made money. Two: going to sleep with F&O positions open. Autopilot is one layer on top of Delta's APIs that covers both, as one journey through the trader's day."

## 0:40 – 2:10 · Step 1: Pick a strategy (on Delta's own page)

1. Show **delta.exchange Marketplace**: each card now has a 🛡 badge. "This is Delta's real page; our extension adds a verdict."
2. Click the badge on a strategy marked *Avoid* (e.g. SOL Trend Scout): "Backtest says 245% a year; live it has made under 1% in 244 days, and its subscribers are down over $5,000."
3. Switch to the app, **step 1**. Click **BTC Consistent Strangles** in the list: the verdict, three facts (live return, backtest promise, what its subscribers made) and **how much to put in** for your budget. The chart and reasons are under **See the evidence**.
4. "And after you join, it keeps watching." Pick **ETH Consistent Strangles**, ₹30,000, all at once, joined **18 Oct**, **Watch it after I join**: it would have warned on **25 Oct at −₹651**; holding on cost **−₹8,451**. "Normal is defined only from days before you joined, so this replay never peeks ahead."
5. Follow **BTC Consistent Strangles** (today's date, the suggested amount). Press **Continue to tonight's positions**.

## 2:10 – 3:10 · Step 2: Tonight's positions

1. Under **Your strategies tonight**: if the followed strategy has a trade open, it is added scaled to my ₹; if not, the app says when it usually opens. Use the **Short strangle** preset (or **Import from my Delta account**).
2. Set **Most I can lose by morning** (e.g. ₹1,500) and wake time 08:00. "Everything in ₹, the way the trader thinks."
3. **Check tonight's risk**.

## 3:10 – 5:10 · Step 3: Protect the night (the AI)

1. Read the answer card: worst plausible loss if you do nothing, with our recommendation, and your budget; then the one-line recommendation.
2. Open **How we got the BTC range**: "A quantile model trained on Delta's candles predicts the 95% move until wake-up. On five months of unseen data it covers 95.3% / 94.6% and is 5–7% tighter than a volatility-only rule. It cross-checks against what Delta's option prices imply."
3. The chart inside: positions vs protection vs closing part, with the budget line.
4. The recommended plan (a **Night Plan** of stop orders, or an option hedge): "Stop orders that wait on Delta and cost nothing on a quiet night. We test three cases: a steady move, a whipsaw (stop fires and the price comes back), and a 1.5% gap through the trigger. If it's a Fed or CPI night, or a gap would break the budget, it picks the option hedge instead, because a stop can't protect against a jump."
5. Press the plan's button (**Place N stop orders on Delta**), then show **demo.delta.exchange → Stop orders**: the real orders. (Optionally **Cancel plan**.)
6. Optional, if time: **Tools → Replay a real night**, 9 Dec FOMC: loss cut from −₹1,723 to −₹849.

## 5:10 – 6:00 · Step 4: Morning brief

"Next morning, one page: what moved, what fired on Delta, and how my strategy is doing: *normal for it, hold*, or *outside its normal range, pause the next part*."

## 6:00 – 7:00 · For Delta (close)

Open **Tools → For Delta**: "2,428 subscribers and $825k in the Marketplace; 35% of them sit in strategies whose subscribers are losing. Subscribers who lose leave. We keep them, size them properly, and turn overnight fear into orders on Delta: stops that pay fees when they fire, and hedges from the book. It's Python on Delta's existing endpoints, no database, no GPU, and the protection lives on Delta, so it works even if we're offline."

---

## Likely questions

**Isn't the Night Plan just a stop-loss?** The order is, on purpose: it's Delta-native and survives our app going offline. The value is choosing *where* and *whether*. We size and place the triggers so the worst case, including a stop that fires and reverses, stays inside the ₹ budget, and we refuse stops on nights a jump is likely and buy options instead.

**How do you know the 95% bound is right?** Trained on one period, calibrated on a later one, tested on a still later one never seen in training: 95.3% up / 94.6% down coverage. The tab *For Delta* shows the report card live. One night in twenty can move further, which is why we also show the loss at twice the move.

**Is the backtest real?** Price paths are Delta's real candles; option prices are modelled (Black-Scholes on trailing volatility), so we present it as a comparison between policies, not a track record. The replay uses Delta's real 5-minute marks.

**Why would Delta show something that makes a strategy look bad?** Because subscribers who lose money quietly leave. Showing the live record and sizing each subscription keeps them trading on Delta, and steers money to strategies that hold up, which is better for creators who are actually good.

**Where does the Marketplace data come from?** Delta's public endpoints that the Marketplace page itself uses: `/v2/strategies` and `/v2/strategies/trades`. No scraping and no key.

**Why does no strategy say "Subscribe" today?** Each one fails a rule on its own live data: 11 lose money or earn under 10% a year (Avoid), and the other 4 are either on a hot run (XRP Directional: +47% in 30 days) or have been flat for 90 days (ETH Trend Edge: +0.4% while its 7-day card shows +9%), so we say join in parts. A strategy that keeps earning without a hot run gets "Subscribe" automatically.

**Is "subscribers lost money because of timing" proven?** No. The subscriber total is Delta's figure; timing (joining after runs, leaving in dips) is our explanation of the gap, and the app words it that way.

**Why a server in Mumbai?** Delta only whitelists trading keys from Indian IPs, so the app runs on AWS Lightsail in Mumbai with a static IP. Without a key it still works in dry run: it builds and signs the exact orders and sends none. Inside Delta this restriction disappears.

**What does "AI" mean here?** Three real decisions: the overnight move model (gradient-boosted quantile regression, calibrated), the protection search (thousands of hedge and stop combinations scored on scenario repricing), and the Marketplace simulation (3,000 bootstrapped months from each strategy's own live days). The text explanations are written from those numbers.

**What would you build next?** A read-only key per user in the extension, so it reads each trader's own positions; push alerts for the watch; and Night Plans that move the stops as the night goes on.
