# 7-minute demo script and Q&A

Before you start: app running on the laptop (live testnet orders), extension loaded, two tabs open: **delta.exchange/app/algo_marketplace** and **localhost:8000**. In the app, follow nothing yet; clear old watches in the Morning brief.

## 0:00 – 0:40 · The problem (no screen needed)

"Delta's traders take two risks alone. One: picking an Algo Marketplace strategy. The page ranks by the last 7 days and shows backtest numbers, and on Delta's own figures subscribers are down in total on 10 of 15 strategies today, even on strategies that made money. Two: going to sleep with F&O positions open. Autopilot is one layer on top of Delta's APIs that covers both, as one journey through the trader's day."

## 0:40 – 2:10 · Step 1: Pick a strategy (on Delta's own page)

1. Show **delta.exchange Marketplace**: each card now has a 🛡 badge. "This is Delta's real page; our extension adds a verdict."
2. Click the badge on a strategy marked *Avoid* (e.g. SOL Trend Scout): "Backtest says 245% a year; live it has made under 1% in 244 days, and its subscribers are down over $5,000."
3. Switch to the app, **step 1**. Point at the table: *Delta 7-day rank* vs our ranking. Click **BTC Consistent Strangles**: chart of live vs the backtest pace, verdict, **size for your budget**, and the numbered *Why this verdict*.
4. "And after you join, it keeps watching." Pick **SOL Trend Scout**, join date **1 Nov**, **Watch it for me**: the red dot shows the day it would have warned you and what exiting then would have saved. "Normal is defined only from days before you joined, so this replay never peeks ahead."
5. Follow **BTC Consistent Strangles** (today's date, the suggested amount). Press **Next**.

## 2:10 – 3:10 · Step 2: Tonight's positions

1. "The strategy I just followed has a trade open right now. Here it is, scaled to my ₹." Click **Add to tonight's positions** (if it has no open trade, say so and use the **Short strangle** preset).
2. Set **Most I can lose by morning** (e.g. ₹1,500) and wake time 08:00. "Everything in ₹, the way the trader thinks."
3. **Arm Away Mode**.

## 3:10 – 5:10 · Step 3: Protect the night (the AI)

1. Read the top card: worst plausible loss vs budget, and the one-line recommendation.
2. Open **Why this range?**: "A quantile model trained on Delta's candles predicts the 95% move until wake-up. On five months of unseen data it covers 95.2% / 94.5% and is 5–7% tighter than a volatility-only rule. It cross-checks against what Delta's option prices imply."
3. The chart: positions vs protection vs closing part, with the budget line.
4. The **Night Plan** box: "Stop orders that wait on Delta and cost nothing on a quiet night. We test three cases: a steady move, a whipsaw (stop fires and the price comes back), and a 1.5% gap through the trigger. If it's a Fed or CPI night, or a gap would break the budget, it picks the option hedge instead, because a stop can't protect against a jump."
5. **Place Night Plan on Delta**, then show **demo.delta.exchange → Stop orders**: the real orders. (Optionally **Cancel plan**.)
6. Optional, if time: **More → Replay a real night**, 9 Dec FOMC: loss cut from −₹1,723 to −₹849.

## 5:10 – 6:00 · Step 4: Morning brief

"Next morning, one page: what moved, what fired on Delta, and how my strategy is doing: *normal for it, hold*, or *outside its normal range, pause the next part*."

## 6:00 – 7:00 · For Delta (close)

Open **More → For Delta**: "2,421 subscribers and $824k in the Marketplace; 36% of them sit in strategies whose subscribers are losing. Subscribers who lose leave. We keep them, size them properly, and turn overnight fear into orders on Delta: stops that pay fees when they fire, and hedges from the book. It's Python on Delta's existing endpoints, no database, no GPU, and the protection lives on Delta, so it works even if we're offline."

---

## Likely questions

**Isn't the Night Plan just a stop-loss?** The order is, on purpose: it's Delta-native and survives our app going offline. The value is choosing *where* and *whether*. We size and place the triggers so the worst case, including a stop that fires and reverses, stays inside the ₹ budget, and we refuse stops on nights a jump is likely and buy options instead.

**How do you know the 95% bound is right?** Trained on one period, calibrated on a later one, tested on a still later one never seen in training: 95.2% up / 94.5% down coverage. The tab *For Delta* shows the report card live. One night in twenty can move further, which is why we also show the loss at twice the move.

**Is the backtest real?** Price paths are Delta's real candles; option prices are modelled (Black-Scholes on trailing volatility), so we present it as a comparison between policies, not a track record. The replay uses Delta's real 5-minute marks.

**Why would Delta show something that makes a strategy look bad?** Because subscribers who lose money quietly leave. Showing the live record and sizing each subscription keeps them trading on Delta, and steers money to strategies that hold up, which is better for creators who are actually good.

**Where does the Marketplace data come from?** Delta's public endpoints that the Marketplace page itself uses: `/v2/strategies` and `/v2/strategies/trades`. No scraping and no key.

**Is "subscribers lost money because of timing" proven?** No. The subscriber total is Delta's figure; timing (joining after runs, leaving in dips) is our explanation of the gap, and the app words it that way.

**Why does the Render link show "dry run"?** Delta only whitelists trading keys from India IPs; Render's free region is Singapore. The hosted app builds and signs the exact orders; the live testnet orders in this demo come from our laptop in India. Inside Delta this restriction disappears.

**What does "AI" mean here?** Three real decisions: the overnight move model (gradient-boosted quantile regression, calibrated), the protection search (thousands of hedge and stop combinations scored on scenario repricing), and the Marketplace simulation (3,000 bootstrapped months from each strategy's own live days). The text explanations are written from those numbers.

**What would you build next?** A read-only key per user in the extension, so it reads each trader's own positions; push alerts for the watch; and Night Plans that move the stops as the night goes on.
