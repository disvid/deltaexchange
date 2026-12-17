const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
let INR = 85, positions = [], chains = {}, session = "", lastHedge = null;
const inr = usd => (usd < 0 && Math.round(usd * INR) !== 0 ? "−" : "") + "₹" + Math.abs(Math.round(usd * INR)).toLocaleString("en-IN");
const ist = t => new Date(t * 1000).toLocaleString("en-IN", {timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"});

async function api(path, body) {
  const r = await fetch(path, body ? {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)} : {});
  const d = await r.json().catch(() => ({detail: "Server error " + r.status}));
  if (!r.ok) throw new Error(typeof d.detail === "string" ? d.detail : "Please check your inputs: " + d.detail.map(e => e.loc.at(-1) + " " + e.msg).join(", "));
  return d;
}
async function busy(btn, out, fn) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = "Working…";
  try { await fn(); }
  catch (e) { out.innerHTML = `<div class="card red">${esc(e.message)}</div>`; }
  finally { btn.disabled = false; btn.textContent = label; }
}

// ---------- charts ----------
function chart(xs, series, {xfmt, budget, height = 260} = {}) {
  const W = 700, H = height, L = 70, R = 10, T = 10, B = 26;
  const ys = series.flatMap(s => s.y).concat(budget !== undefined ? [-budget] : [], [0]);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  if (hi === lo) hi = lo + 1;
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const x = v => L + (v - xs[0]) / (xs.at(-1) - xs[0] || 1) * (W - L - R);
  const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  let g = "";
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw / INR || 1)) / INR;
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(v => v >= raw) || raw;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step)
    g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${inr(v)}</text>`;
  for (let i = 0; i <= 4; i++) {
    const xv = xs[0] + (xs.at(-1) - xs[0]) * i / 4;
    g += `<text x="${x(xv)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === 4 ? "end" : "middle"}">${xfmt(xv)}</text>`;
  }
  g += `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="var(--faint)"/>`;
  if (budget !== undefined) g += `<line x1="${L}" x2="${W - R}" y1="${y(-budget)}" y2="${y(-budget)}" stroke="var(--red)" stroke-dasharray="6 4"/><text x="${W - R}" y="${y(-budget) - 4}" text-anchor="end">your budget</text>`;
  for (const s of series)
    g += `<polyline fill="none" stroke="${s.color}" stroke-width="1.8" points="${s.y.map((v, i) => `${x(xs[i]).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}"/>`;
  return `<svg viewBox="0 0 ${W} ${H}">${g}</svg><div class="legend">${series.map(s => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join("")}</div>`;
}

// ---------- positions ----------
async function chain(und) { chains[und] = await api("/api/chain/" + und); return chains[und]; }
const label = i => i.kind === "perp" ? `${i.symbol} (perpetual)` : `${i.symbol} · ${i.kind} ${i.strike} @ $${i.mark.toFixed(1)}`;
async function fillContracts(undSel, sel) {
  const c = await chain($(undSel).value);
  $(sel).innerHTML = c.instruments.map(i => `<option value="${i.symbol}">${esc(label(i))}</option>`).join("");
}
function drawPositions() {
  $("#positions tbody").innerHTML = positions.map((p, i) =>
    `<tr><td>${esc(p.symbol)}</td><td><input type="number" data-i="${i}" value="${p.lots}" step="10"></td><td><button data-del="${i}">✕</button></td></tr>`).join("")
    || `<tr><td colspan="3" class="hint">No positions yet</td></tr>`;
}
$("#positions").addEventListener("change", e => { if (e.target.dataset.i !== undefined) positions[+e.target.dataset.i].lots = Math.trunc(+e.target.value || 0); });
$("#positions").addEventListener("click", e => { if (e.target.dataset.del !== undefined) { positions.splice(+e.target.dataset.del, 1); drawPositions(); } });
$("#add").onclick = () => {
  const lots = Math.trunc(+$("#lots").value);
  if (!lots || !$("#contract").value) return;
  positions.push({symbol: $("#contract").value, lots}); drawPositions();
};
async function preset(name) {
  const und = $("#und").value;
  if (name === "perp") { positions = [{symbol: "BTCUSD", lots: 100}]; drawPositions(); return; }
  const c = await chain(und);
  const opts = c.instruments.filter(i => i.kind !== "perp");
  // first expiry that is still alive tomorrow morning
  const expiry = [...new Set(opts.map(i => i.expiry))].find(e => e > Date.now() / 1000 + 20 * 3600);
  const pick = (kind, target) => opts.filter(i => i.expiry === expiry && i.kind === kind)
    .sort((a, b) => Math.abs(a.strike - target) - Math.abs(b.strike - target))[0];
  const legs = [pick("call", c.spot * 1.02)];
  if (name === "strangle") legs.push(pick("put", c.spot * 0.98));
  positions = legs.filter(Boolean).map(i => ({symbol: i.symbol, lots: -100}));
  drawPositions();
}
$$("[data-preset]").forEach(b => b.onclick = () => preset(b.dataset.preset).catch(e => $("#account").textContent = e.message));
$("#import").onclick = async () => {
  const a = await api("/api/account");
  if (!a.connected) { $("#account").textContent = a.reason; return; }
  const usable = a.positions.filter(p => /^(BTCUSD|ETHUSD|[CP]-(BTC|ETH)-)/.test(p.symbol));
  if (usable.length) { positions = usable.map(p => ({symbol: p.symbol, lots: p.lots})); drawPositions(); }
  $("#account").textContent = `Connected to ${a.testnet ? "Delta testnet" : "Delta"} account. ${usable.length} open position(s). ` +
    a.balances.map(b => `${b.asset} ${(+b.balance).toFixed(2)}`).join(", ");
};

// ---------- away mode ----------
function scenario() {
  const iv = +$("#iv").value;
  return {positions: positions.filter(p => p.lots), budget_inr: +$("#budget").value, wake: $("#wake").value,
    move_multiplier: +$("#mm").value, iv_shock: iv < 0 ? null : iv / 100,
    events: $$(".ev:checked").map(c => c.value), session_id: session};
}
$("#mm").oninput = e => $("#mmOut").textContent = (+e.target.value).toFixed(1);
$("#iv").oninput = e => $("#ivOut").textContent = +e.target.value < 0 ? "model" : "+" + e.target.value + "%";

const px = v => "$" + (+v).toLocaleString("en-US", {maximumFractionDigits: +v < 10 ? 2 : 1});
const ACTION = {NO_ACTION: "No hedge needed", HEDGE: "Protect tonight", RESIZE: "Reduce size", PAUSE: "Pause new entries"};

function resultCard(u) {
  const p = u.prediction, a = u.assessment, h = a.hedge, r = a.resize, n = a.night_plan;
  const recNP = a.action === "HEDGE" && a.recommend === "NIGHT_PLAN";
  const opts = [];
  if (n && n.meets_budget && a.action === "HEDGE") opts.push({best: recNP, title: "Stop orders on Delta",
    sub: `Cost nothing unless the price moves. Worst case ${inr(Math.max(n.worst_usd, n.whipsaw_usd))}; ${inr(n.gap_worst_usd)} if the price jumps straight through a stop.`,
    rows: n.legs.map(l => [`${l.side === "sell" ? "Sell" : "Buy"} ${l.lots} ${esc(l.symbol)}`, `if the price ${l.side === "sell" ? "falls" : "rises"} to ${px(l.stop_price)} (${l.trigger_pct > 0 ? "+" : ""}${l.trigger_pct.toFixed(1)}%)`]),
    btn: `<button class="primary wide" data-plan="${n.plan_id}">Place ${n.legs.length} stop orders on Delta</button><button class="link" data-cancel="${n.plan_id}">Cancel them</button>`});
  if (h && h.meets_budget && a.action === "HEDGE") opts.push({best: !recNP, title: `Option hedge for ${inr(h.upfront_usd)}`,
    sub: `Caps the worst case at ${inr(h.worst_usd)}, even on a jump. Costs about ${inr(h.quiet_cost_usd)} if the night is quiet.`,
    rows: h.legs.map(l => [`Buy ${l.lots} ${esc(l.symbol)}`, `limit ${px(l.price)}, ${inr(l.premium_usd)}`]),
    btn: `<button class="primary wide" data-plan="${h.plan_id}">Buy the hedge on Delta for ${inr(h.upfront_usd)}</button>`});
  if (r && (a.action === "HEDGE" || a.action === "RESIZE")) opts.push({best: a.action === "RESIZE", title: `Close ${r.close_pct}% tonight`,
    sub: `Reduce-only orders. Worst case ${inr(r.worst_usd)}.`,
    rows: r.legs.map(l => [`${l.lots > 0 ? "Buy" : "Sell"} ${Math.abs(l.lots)} ${esc(l.symbol)}`, `limit ${px(l.price)}`]),
    btn: `<button class="primary wide" data-plan="${r.plan_id}">Place reduce-only orders</button>`});
  const opt = o => `<div class="plan ${o.best ? "best" : ""}"><h3>${o.title}</h3><p class="hint">${o.sub}</p>
    <table>${o.rows.map(([x, y]) => `<tr><td>${x}</td><td>${y}</td></tr>`).join("")}</table>${o.btn}</div>`;
  const best = opts.find(o => o.best), others = opts.filter(o => !o.best);
  const series = [{name: "As you are", color: "var(--red)", y: a.curve}];
  if (h && a.action === "HEDGE") series.push({name: "With the hedge", color: "var(--green)", y: h.curve});
  if (r && a.action !== "NO_ACTION") series.push({name: `After closing ${r.close_pct}%`, color: "var(--amber)", y: r.curve});
  return `${best ? opt(best) : ""}
    ${a.recommend_reason && a.action === "HEDGE" ? `<p class="hint because">Why this one: ${esc(a.recommend_reason)}</p>` : ""}
    ${others.length ? `<details><summary>Other ways to protect (${others.length})</summary>${others.map(opt).join("")}</details>` : ""}
    <details><summary>How we got the ${u.underlying} range</summary>
      <p>The model expects ${u.underlying} (now $${a.spot.toLocaleString()}) to stay between −${(p.down * 100).toFixed(1)}% and +${(p.up * 100).toFixed(1)}% until you are back, 19 nights in 20. If the move is twice that, the loss would be ${inr(a.stress_usd)}.</p>
      <p class="hint">Volatility over the last day ${(p.annual_vol * 100).toFixed(0)}% a year; implied volatility jump tested +${(u.iv_shock * 100).toFixed(0)}%.
      ${u.implied_move ? `Delta's option prices imply about ±${(u.implied_move * 100).toFixed(1)}%.` : ""}
      Biggest drivers: ${p.drivers.map(d => esc(d.name)).join(", ")}.
      ${p.events.concat(p.forced_events.map(x => ({name: x}))).map(e => `<b class="amber">${esc(e.name)} tonight.</b>`).join(" ")}
      ${p.unsure.map(x => `<b class="red">Unsure: ${esc(x)}.</b>`).join(" ")}</p>
      ${chart(a.moves, series, {xfmt: v => (v > 0 ? "+" : "") + v.toFixed(1) + "%", budget: u.budget_usd})}
    </details>`;
}

$("#arm").onclick = () => busy($("#arm"), $("#result"), async () => {
  if (!positions.some(p => p.lots)) throw new Error("Add at least one position first.");
  $("#result").innerHTML = `<div class="card empty">Reading Delta's live option chain and running the model…</div>`;
  const d = await api("/api/away", scenario());
  session = d.session_id;
  lastHedge = d.results.map(u => u.assessment.hedge).find(h => h && h.legs) || lastHedge;
  const worst = d.results.reduce((s, u) => s + u.assessment.worst_usd, 0);
  const rec = d.results.map(u => u.assessment).find(a => a.action !== "NO_ACTION");
  const recText = !rec ? "No protection needed: tonight's worst case fits your budget."
    : rec.action === "HEDGE" && rec.recommend === "NIGHT_PLAN" ? `Recommended: Night Plan, ${rec.night_plan.legs.length} stop orders on Delta that cost nothing unless the price moves. Worst case drops to ${inr(Math.max(rec.night_plan.worst_usd, rec.night_plan.whipsaw_usd))}${rec.night_plan.gap_worst_usd > d.budget_usd ? ` (${inr(rec.night_plan.gap_worst_usd)} if the price jumps straight through a stop)` : ""}.`
    : rec.action === "HEDGE" ? `Recommended: an option hedge for ${inr(rec.hedge.upfront_usd)}. Worst case drops to ${inr(rec.hedge.worst_usd)}.`
    : rec.action === "RESIZE" ? `Recommended: close ${rec.resize.close_pct}% tonight. Worst case drops to ${inr(rec.resize.worst_usd)}.`
    : "Recommended: pause new entries tonight.";
  const src = d.explanation_source === "template" ? "Written from the model's numbers" : "Written by an LLM from the model's numbers, checked against them";
  const afterOf = a => a.action === "HEDGE" && a.recommend === "NIGHT_PLAN" ? Math.max(a.night_plan.worst_usd, a.night_plan.whipsaw_usd)
    : a.action === "HEDGE" ? a.hedge.worst_usd : a.action === "RESIZE" ? a.resize.worst_usd : a.worst_usd;
  const after = d.results.reduce((t, u) => t + afterOf(u.assessment), 0);
  const decision = !rec ? ["No action", "fits your budget", "OK"] : rec.action === "HEDGE" && rec.recommend === "NIGHT_PLAN" ? ["Night Plan", `${rec.night_plan.legs.length} stop orders on Delta · ₹0 unless it moves`, "NIGHT"]
    : rec.action === "HEDGE" ? ["Option hedge", `${inr(rec.hedge.upfront_usd)} up front`, "HEDGE"] : rec.action === "RESIZE" ? [`Close ${rec.resize.close_pct}%`, "reduce-only orders", "STAGGER"] : ["Pause", "no new entries tonight", "AVOID"];
  LAST_ARM = {d, recText, worst, after, decision};
  const over = worst > d.budget_usd;
  $("#protectTitle").textContent = `Tonight, until ${new Date(d.wake * 1000).toLocaleTimeString("en-IN", {timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit"})}`;
  $("#result").innerHTML = `<div class="pane answercard">
      <div class="nums">
        <div><span>Worst plausible loss if you do nothing</span><b class="${over ? "red" : "teal"}">${inr(worst)}</b></div>
        ${rec ? `<div><span>With our recommendation</span><b class="${after <= d.budget_usd ? "teal" : "amber"}">${inr(after)}</b></div>` : ""}
        <div><span>Your budget</span><b>${inr(d.budget_usd)}</b></div>
      </div>
      ${budgetBar(worst, after, d.budget_usd)}
      <p class="answer">${esc(recText)}</p>
      ${d.results.map(resultCard).join("")}
      <details><summary>The full reasoning</summary><p>${esc(d.explanation)}</p><p class="hint">${src}.</p></details>
    </div><div id="orders"></div>`;
  drawValue(); done("away"); go("protect");
});

function receipt(results, what) {
  if (!LAST_ARM) return "";
  const ids = results.filter(r => r.ok && r.order_id).map(r => "#" + r.order_id);
  const a = LAST_ARM;
  return `<dl class="receipt"><b>Decision record · ${ist(Date.now() / 1000)}</b>
    <dt>You</dt><dd>Armed Away Mode on ${positions.filter(p => p.lots).length} position(s) with a ${inr(a.d.budget_usd)} budget until ${ist(a.d.wake)}, .</dd>
    <dt>Autopilot saw</dt><dd>Worst plausible loss ${inr(a.worst)}, against your ${inr(a.d.budget_usd)}.</dd>
    <dt>Autopilot recommended</dt><dd>${esc(a.recText.replace(/^Recommended: /, ""))}</dd>
    <dt>You chose</dt><dd>${esc(what.trim())}</dd>
    <dt>On Delta</dt><dd>${ids.length ? `Orders ${ids.join(", ")} on Delta testnet. Check them on demo.delta.exchange.` : results.some(r => r.mode === "dry-run") ? "Dry run: the signed requests are shown above; nothing was sent." : "Nothing accepted; see the reason above."}</dd></dl>`;
}
function orderReport(results) {
  return results.map(r => r.mode === "testnet" && r.ok
    ? `<p class="teal">✔ Testnet order ${r.order_id} (${esc(r.state)}): ${r.sent.side} ${r.sent.size} ${esc(r.sent.product_symbol)} @ ${r.sent.limit_price}. ${r.note ? esc(r.note) : ""}</p>`
    : `${r.ok ? '<p class="amber">Dry run: signed request built, nothing sent.</p>' : `<p class="red">Testnet refused: ${esc(r.error)}</p>`}<pre>${esc(JSON.stringify(r.request, null, 2))}</pre>`).join("");
}
document.addEventListener("click", e => {
  const cid = e.target.dataset.cancel;
  if (cid) {
    const box = document.createElement("div");
    e.target.after(box);
    api("/api/cancel?session_id=" + encodeURIComponent(session), {plan_id: cid})
      .then(d => box.innerHTML = d.results.map(r => r.ok ? `<p class="teal">Cancelled order ${r.order_id} on Delta.</p>` : `<p class="red">${esc(r.error)}</p>`).join(""))
      .catch(err => box.innerHTML = `<p class="red">${esc(err.message)}</p>`);
    return;
  }
  const id = e.target.dataset.plan;
  if (!id) return;
  const box = document.createElement("div");
  e.target.after(box);
  e.target.disabled = true;
  api("/api/execute?session_id=" + encodeURIComponent(session), {plan_id: id})
    .then(d => { box.innerHTML = orderReport(d.results) + receipt(d.results, e.target.textContent); done("protect"); })
    .catch(err => box.innerHTML = `<p class="red">${esc(err.message)}</p>`);
});

// ---------- bot gateway ----------
$("#fire").onclick = () => busy($("#fire"), $("#botOut"), async () => {
  if (!positions.length) await preset("strangle");
  const d = await api("/api/signal", {...scenario(), symbol: $("#bContract").value, side: $("#bSide").value,
    lots: +$("#bLots").value, approval_lots: +$("#bApprove").value});
  $("#botOut .empty")?.remove();
  const BOT = {ALLOW: "Allowed", CAP: "Capped", HOLD: "Held for you", BLOCK: "Blocked"};
  const why = String(d.reason || ""), over = d.worst_after_usd > $("#budget").value / INR;
  $("#botOut").insertAdjacentHTML("afterbegin", `<div class="card"><div class="whead"><span class="tag ${d.verdict}">${BOT[d.verdict] || d.verdict}</span>
    <b>${$("#bSide").value} ${d.requested_lots} × ${esc($("#bContract").value)}</b></div>
    <p class="answer">${esc(why.charAt(0).toUpperCase() + why.slice(1))}.${d.verdict === "CAP" ? ` Sending ${d.lots} lots instead.` : ""}</p>
    <div class="nums small">
      <div><span>Worst overnight loss now</span><b>${inr(d.worst_before_usd)}</b></div>
      <div><span>If this order goes through</span><b class="${over ? "red" : "teal"}">${inr(d.worst_after_usd)}</b></div>
      <div><span>Your budget</span><b>${inr($("#budget").value / INR)}</b></div></div>
    ${d.plan_id ? `<button data-plan="${d.plan_id}" class="primary">${d.verdict === "HOLD" ? "Approve and send" : "Send order"}</button>` : ""}</div>`);
});

// ---------- morning brief ----------
$("#loadBrief").onclick = () => busy($("#loadBrief"), $("#briefOut"), async () => {
  const subs = await api("/api/watch").then(r => r.watch).catch(() => []);
  const flagged = subs.filter(w => !w.error && w.status !== "NORMAL").length, subsPnl = subs.reduce((t, w) => t + (w.pnl_inr || 0), 0);
  const kpi = (l, v, c = "") => `<div class="kpi"><small>${l}</small><b class="${c}">${v}</b></div>`;
  const subsTiles = subs.length ? kpi("Strategies watched", subs.length) + kpi("Need attention", flagged ? `${flagged} ⚠` : "0 ✓", flagged ? "red" : "teal")
    + kpi("Your strategies P&L", (subsPnl < 0 ? "−₹" : "+₹") + Math.abs(subsPnl).toLocaleString("en-IN"), subsPnl < 0 ? "red" : "teal") : "";
  const subsHtml = subs.length ? `<h3>Your Marketplace strategies</h3><div class="stack">${subs.map(watchCard).join("")}</div>` : "";
  if (!session) {
    $("#briefOut").innerHTML = (subsTiles ? `<div class="kpis">${subsTiles}</div>` : "") + (subsHtml || "") + `<p class="hint">Arm Away Mode (step 2) to add your overnight positions to this brief.</p>`;
    bindWatch($("#briefOut")); return done("brief");
  }
  const d = await api("/api/brief/" + session);
  const np = (d.night_plan || []), fired = np.filter(o => /fill|closed/i.test(o.state || "")).length;
  $("#briefOut").innerHTML = `<div class="kpis">${kpi("Positions overnight", inr(d.pnl_usd), d.pnl_usd < 0 ? "red" : "teal")}${kpi("Protection P&L", inr(d.hedge_pnl_usd), d.hedge_pnl_usd < 0 ? "red" : "teal")}${np.length ? kpi("Night Plan stops", `${np.length} placed · ${fired} fired`) : ""}${subsTiles}</div>`
    + subsHtml + `<h3>Your positions overnight</h3><div class="stats">
    <div class="stat"><small>Since ${ist(d.armed_at)}</small><b class="${d.pnl_usd < 0 ? "red" : "teal"}">${inr(d.pnl_usd)}</b></div>
    <div class="stat"><small>Hedge P&L (paper in dry run)</small><b>${inr(d.hedge_pnl_usd)}</b></div>
    <div class="stat"><small>Minutes elapsed</small><b>${Math.round((d.now - d.armed_at) / 60)}</b></div></div>
    <table><tr><th>Contract</th><th>Lots</th><th>Price then → now</th><th>Underlying then → now</th><th>P&L</th></tr>
    ${d.legs.map(l => `<tr><td>${esc(l.symbol)}</td><td>${l.lots}</td><td>$${l.mark_then.toFixed(2)} → $${l.mark_now.toFixed(2)}</td><td>$${l.spot_then} → $${l.spot_now}</td><td>${inr(l.pnl_usd)}</td></tr>`).join("")}</table>
    <h3>What Autopilot did and why</h3>${d.log.map(x => `<p><span class="hint">${ist(x.time)}</span> ${esc(x.text)}</p>`).join("")}
    ${(d.night_plan || []).length ? `<h3>Night Plan on Delta</h3>${d.night_plan.map(o => `<p>Order ${o.order_id}: ${esc(o.error || `${o.state}: ${o.side} ${o.size} if the price crosses ${o.stop_price}${o.average_fill_price ? `, filled at ${o.average_fill_price}` : ""}`)}</p>`).join("")}` : ""}`;
  bindWatch($("#briefOut")); done("brief");
});

// ---------- replay ----------
$("#rUnd").onchange = () => { $("#rCall").value = ""; $("#rPut").value = ""; };
$("#rDate").onchange = () => { $("#rCall").value = ""; $("#rPut").value = ""; };
$("#runReplay").onclick = () => busy($("#runReplay"), $("#replayOut"), async () => {
  $("#replayOut").innerHTML = `<div class="card empty">Fetching that night's option prices from Delta and training the model on earlier data only…</div>`;
  const d = await api("/api/replay", {underlying: $("#rUnd").value, date: $("#rDate").value, sleep: $("#rSleep").value,
    wake: $("#rWake").value, budget_inr: +$("#rBudget").value, lots: +$("#rLots").value,
    call_strike: +$("#rCall").value || null, put_strike: +$("#rPut").value || null});
  const a = d.assessment, end = d.naked.at(-1), endH = d.hedged ? d.hedged.at(-1) : null;
  const series = [{name: "Unhedged", color: "var(--red)", y: d.naked}];
  if (d.hedged) series.push({name: "With Autopilot's hedge", color: "var(--green)", y: d.hedged});
  const lo = Math.min(...d.naked), loAt = ist(d.times[d.naked.indexOf(lo)]);
  const loH = d.hedged ? Math.min(...d.hedged) : null, B = d.budget_usd;
  const signed = v => (v > 0 ? "+" : "") + inr(v), cls = v => v < 0 ? "red" : "teal";
  const answer = (a.action === "NO_ACTION" ? "Before bed the model saw no need to protect this night. "
      : `Before bed the model said: ${ACTION[a.action].toLowerCase()}. `)
    + `Unhedged, the worst moment was ${inr(lo)} at ${loAt.split(", ").pop()}, ${-lo > B ? "past" : "inside"} your ${inr(B)} budget`
    + (loH !== null ? `; with the hedge it was ${inr(loH)}.` : ".");
  $("#replayOut").innerHTML = `<div class="card answercard">
      <div class="whead"><span class="tag ${a.action}">${ACTION[a.action]}</span><b>${d.underlying}, ${ist(d.arm)} → ${ist(d.wake)}</b></div>
      <p class="answer">${esc(answer)}</p>
      <div class="nums small">
        <div><span>Model's worst case, before bed</span><b>${inr(a.worst_usd)}</b><em>19 nights in 20 stay inside this</em></div>
        <div><span>Deepest loss that night</span><b class="${-lo > B ? "red" : "teal"}">${inr(lo)}</b><em>${loH !== null ? `with the hedge ${inr(loH)}` : "no hedge added"}</em></div>
        <div><span>Woke up to</span><b class="${cls(end)}">${signed(end)}</b><em>${endH !== null ? `with the hedge ${signed(endH)}` : `${d.underlying} moved ${(d.actual.close * 100).toFixed(2)}%`}</em></div>
      </div>
      ${chart(d.times, series, {xfmt: ist, budget: B})}
      ${endH !== null ? `<p class="hint">On this night the hedge ${d.hedge_pnl_usd >= 0 ? "saved" : "cost"} ${inr(Math.abs(d.hedge_pnl_usd))} by morning. It is insurance: it pays on the nights that break the budget.</p>` : ""}
      <details><summary>The model's full reasoning</summary><p>${esc(d.explanation)}</p></details>
      <details><summary>Contracts at bedtime and wake-up</summary>
        <table><tr><th>Contract</th><th>Lots</th><th>At bedtime</th><th>At wake-up</th></tr>
        ${d.position.map(p => `<tr><td>${esc(p.symbol)}</td><td>${p.lots}</td><td>$${p.mark_then.toFixed(2)}</td><td>$${p.mark_wake.toFixed(2)}</td></tr>`).join("")}</table>
        <p class="hint">The position is rebuilt from the strikes you chose. Hedge fills assume a 3% half-spread, because past order books are not published.</p></details>
    </div>`;
});

// ---------- backtest + value ----------
let lastBt = null;
$("#runBt").onclick = () => busy($("#runBt"), $("#btOut"), async () => {
  const d = await api("/api/backtest", {underlying: $("#vUnd").value, nights: +$("#vNights").value,
    otm_pct: +$("#vOtm").value, budget_inr: +$("#vBudget").value, lots: +$("#vLots").value});
  lastBt = d;
  const colors = ["var(--red)", "var(--amber)", "var(--green)", "var(--accent)", "var(--mute)"];
  const ai = d.rows[2];
  const rnd = d.rows[3], share = ai.nights_hedged / d.nights;
  const verdict = share > 0.9 ? "At this budget almost every night is risky, so the model hedges nearly all of them. Raise the budget to see it choose."
    : `Against random picks of the same ${ai.nights_hedged} nights, the model ${ai.total_usd >= rnd.total_usd ? "earned " + inr(ai.total_usd - rnd.total_usd) + " more" : "earned " + inr(rnd.total_usd - ai.total_usd) + " less"} and its drawdown was ${ai.max_drawdown_usd <= rnd.max_drawdown_usd ? "smaller" : "larger"}.`;
  $("#btOut").innerHTML = `<p><b>${verdict}</b></p><table><tr><th>Policy (${d.nights} nights)</th><th>Total P&L</th><th>Max drawdown</th><th>Worst night</th><th>Nights hedged</th></tr>
    ${d.rows.map(r => `<tr><td>${r.policy}</td><td>${inr(r.total_usd)}</td><td>${inr(r.max_drawdown_usd)}</td><td>${inr(r.worst_night_usd)}</td><td>${r.nights_hedged}</td></tr>`).join("")}</table>
    ${chart(d.dates, d.rows.map((r, i) => ({name: r.policy, color: colors[i], y: r.equity})), {xfmt: t => new Date(t * 1000).toLocaleDateString("en-IN", {day: "numeric", month: "short"})})}`;
  drawValue();
});
$("#runSweep").onclick = () => busy($("#runSweep"), $("#btOut"), async () => {
  // Same backtest at several budgets: is the model's edge over random picks consistent, or one lucky setting?
  const budgets = [5000, 8000, 12000, 20000, 30000], rows = [];
  for (const b of budgets) {
    $("#btOut").innerHTML = `<div class="card empty">Backtesting budget ₹${b.toLocaleString("en-IN")} (${rows.length + 1} of ${budgets.length})…</div>`;
    const d = await api("/api/backtest", {underlying: $("#vUnd").value, nights: +$("#vNights").value,
      otm_pct: +$("#vOtm").value, budget_inr: b, lots: +$("#vLots").value});
    rows.push({b, n: d.nights, ai: d.rows[2], rnd: d.rows[3], never: d.rows[0]});
  }
  const pct = (a, r) => r ? Math.round((1 - a / r) * 100) : 0;
  $("#btOut").innerHTML = `<p><b>Model-picked nights vs the same number of random nights, ${$("#vUnd").value}, ${rows[0].n} nights.</b>
    Drawdown is lower in ${rows.filter(r => r.ai.max_drawdown_usd < r.rnd.max_drawdown_usd).length} of ${rows.length} budgets.</p>
    <table><tr><th>Budget</th><th>Nights hedged</th><th>Max drawdown: model vs random</th><th>Total P&L: model vs random</th><th>Never hedge P&L</th></tr>
    ${rows.map(r => `<tr><td>₹${r.b.toLocaleString("en-IN")}</td><td>${r.ai.nights_hedged}</td>
      <td>${inr(r.ai.max_drawdown_usd)} vs ${inr(r.rnd.max_drawdown_usd)} <b class="${r.ai.max_drawdown_usd <= r.rnd.max_drawdown_usd ? "teal" : "red"}">(${pct(r.ai.max_drawdown_usd, r.rnd.max_drawdown_usd)}% lower)</b></td>
      <td>${inr(r.ai.total_usd)} vs ${inr(r.rnd.total_usd)}</td><td>${inr(r.never.total_usd)}</td></tr>`).join("")}</table>
    <p class="hint">Same modelled option prices as the single backtest; random = average of 500 draws of the same number of nights.</p>`;
});
let sampleHedge = null, sampleBusy = false;
async function loadSampleHedge() {
  // No plan from step 3 yet: size a hedge for a sample 100-lot BTC short strangle on tonight's live chain.
  if (sampleHedge || sampleBusy) return; sampleBusy = true;
  try {
    const c = await chain("BTC"), opts = c.instruments.filter(i => i.kind !== "perp");
    const expiry = [...new Set(opts.map(i => i.expiry))].find(e => e > Date.now() / 1000 + 20 * 3600);
    const pick = (kind, t) => opts.filter(i => i.expiry === expiry && i.kind === kind).sort((a, b) => Math.abs(a.strike - t) - Math.abs(b.strike - t))[0];
    const legs = [pick("call", c.spot * 1.02), pick("put", c.spot * 0.98)].filter(Boolean).map(i => ({symbol: i.symbol, lots: -100}));
    const d = await api("/api/away", {positions: legs, budget_inr: 1000, wake: "08:00", move_multiplier: 1, iv_shock: null, events: [], session_id: ""});
    sampleHedge = d.results.map(u => u.assessment.hedge).find(h => h && h.legs) || null;
  } catch (e) { /* leave the note below */ }
  sampleBusy = false; drawValue();
}
function drawValue() {
  const h = lastHedge || sampleHedge;
  $("#valueBasis").textContent = lastHedge ? "Hedge size and fees come from your plan in step 3. Change the assumptions below."
    : "Hedge size and fees come from a sample 100-lot BTC short strangle on tonight's prices, with a ₹1,000 budget. Change the assumptions below.";
  if (!h) { $("#valueOut").innerHTML = `<p class="hint">Sizing a sample hedge on Delta's live option chain…</p>`; loadSampleHedge(); return; }
  const lastHedgeSaved = lastHedge; lastHedge = h;
  const fees = lastHedge.legs.reduce((s, l) => s + l.fees_usd, 0);
  const notional = lastHedge.legs.reduce((s, l) => s + l.notional_usd, 0) * 2;
  const hedges = +$("#nTraders").value * $("#flagPct").value / 100 * $("#takePct").value / 100 * 365;
  const crore = usd => "₹" + (usd * INR / 1e7).toLocaleString("en-IN", {minimumFractionDigits: 2, maximumFractionDigits: 2}) + " cr";
  $("#valueOut").innerHTML = `<div class="stat"><small>Extra hedge orders a year</small><b>${Math.round(hedges * lastHedge.legs.length * 2).toLocaleString("en-IN")}</b></div>
    <div class="stat"><small>Extra options volume (notional)</small><b>${crore(notional * hedges)}</b></div>
    <div class="stat"><small>Extra fee revenue (excl. GST)</small><b>${crore(fees * hedges)}</b></div>
    <div class="stat"><small>Per hedge (entry + exit)</small><b>${inr(fees)} fees</b></div>`;
  lastHedge = lastHedgeSaved;
}
["#nTraders", "#flagPct", "#takePct"].forEach(s => $(s).oninput = drawValue);


// ---------- Subscribe Guard: before you join ----------
let SMART = null, LAST_ARM = null;
const pct = (v, d = 1) => v === null || v === undefined ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(d) + "%";
const usd0 = v => v === null || v === undefined ? "–" : (v < 0 ? "−$" : "+$") + Math.abs(Math.round(v)).toLocaleString("en-US");
const VERDICT = {OK: "Subscribe", STAGGER: "Join in parts", WAIT: "Wait", AVOID: "Avoid for now"};
function spark(eq, bt, days) {
  const W = 520, H = 150, L = 44, R = 8, T = 8, B = 20;
  const btLine = bt ? eq.map((_, i) => bt * (i + 1) / 365) : [];
  const ys = eq.concat(btLine, [0]);
  let lo = Math.min(...ys), hi = Math.max(...ys); if (hi === lo) hi = lo + 1;
  const x = i => L + i / Math.max(eq.length - 1, 1) * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const path = a => a.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join("");
  let g = `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="var(--faint)"/>`;
  [lo, (lo + hi) / 2, hi].forEach(v => g += `<text x="${L - 5}" y="${y(v) + 4}" text-anchor="end">${pct(v, 0)}</text>`);
  g += `<text x="${L}" y="${H - 4}">launch</text><text x="${W - R}" y="${H - 4}" text-anchor="end">today (${days} days)</text>`;
  if (bt) g += `<path d="${path(btLine)}" fill="none" stroke="var(--amber)" stroke-dasharray="5 4" stroke-width="1.5"/>`;
  g += `<path d="${path(eq)}" fill="none" stroke="var(--green)" stroke-width="2"/>`;
  return `<svg class="spark" viewBox="0 0 ${W} ${H}">${g}</svg><div class="legend"><span><i style="background:var(--green)"></i>Live result on Delta</span>${bt ? `<span><i style="background:var(--amber)"></i>Pace the backtest promised</span>` : ""}</div>`;
}
function smartDetail(id) {
  const r = SMART.rows.find(x => x.id === id); SELECTED = id;
  $$("#smartTable .srow").forEach(b => b.classList.toggle("sel", +b.dataset.id === id));
  const join = r.verdict === "OK" || r.verdict === "STAGGER";
  const subs = r.subscriber_pnl_usd;
  const sim = r.sim || {};
  $("#smartDetail").innerHTML = `
    <span class="verdict big ${r.verdict}">${VERDICT[r.verdict]}</span>
    <h2 class="dname">${esc(r.name)}</h2>
    <p class="by">${esc(r.creator || "")}${r.tags && r.tags.length ? ", " + r.tags.slice(0, 2).map(esc).join(", ").toLowerCase() : ""}</p>
    <p class="answer">${esc(r.headline)}.</p>
    <dl class="facts">
      <div><dt>Live since launch</dt><dd class="${(r.live_pct || 0) < 0 ? "red" : ""}">${pct(r.live_pct)}</dd><small>${r.live_days} days</small></div>
      <div><dt>Backtest promised</dt><dd>${r.backtest_annual_pct === null ? "–" : Math.round(r.backtest_annual_pct) + "%"}</dd><small>a year</small></div>
      <div><dt>Its subscribers made</dt><dd class="${(subs || 0) < 0 ? "red" : "teal"}">${usd0(subs)}</dd><small>in total, ${r.subscribers} people</small></div>
    </dl>
    ${join ? `<div class="sizebox"><p>Put in up to <b>₹${(r.max_amount_inr || 0).toLocaleString("en-IN")}</b>${r.verdict === "STAGGER" ? ", a third each week" : ""}.</p>
      <p class="hint">Sized so a bad month, the worst 1 in 20, stays inside your ₹${(+$("#sBudget").value || 10000).toLocaleString("en-IN")}.${sim.p_loss !== undefined ? ` Chance of being down after 30 days: ${Math.round(sim.p_loss * 100)}%.` : ""}</p></div>`
      : `<div class="sizebox warnbox"><p>${r.verdict === "WAIT" ? "Too little live history to size a subscription yet." : "We would not put new money in today."}</p></div>`}
    ${followForm(r)}
    <details><summary>See the evidence</summary>
      ${r.equity ? spark(r.equity, r.backtest_annual_pct, r.live_days) : ""}
      <ol class="why">${r.reasons.map(x => `<li>${esc(x)}</li>`).join("")}</ol>
      <p class="hint">Delta's 7-day ranking puts it #${r.rank_7d} of ${SMART.rows.length}. Method: profit per IST day from Delta's live trade list, per $1,000; 3,000 simulated months built from its own live days. Past live trades are evidence, not a promise.</p>
    </details>`;
  $("#follow").onclick = () => busy($("#follow"), $("#watchOut"), async () => {
    const dt = $("#fDate").value ? Date.parse($("#fDate").value + "T10:00:00+05:30") / 1000 : null;
    const joined = dt && dt < Date.now() / 1000 - 3600 ? dt : null;
    await api("/api/watch", {strategy_id: r.id, amount_inr: +$("#fAmt").value, budget_inr: +$("#sBudget").value || 10000, joined, plan: $("#fPlan").value});
    await drawWatch(); done("smart");
    $("#watchWrap").scrollIntoView({behavior: "smooth", block: "start"});
  });
}
function drawSmart() {
  const d = SMART, s = d.summary;
  $("#smartSrc").textContent = (d.source === "live" ? "Live from Delta's Marketplace, " : "Saved copy of Delta's Marketplace, ") + ist(d.fetched_at);
  $("#smartFact").innerHTML = `On Delta's own figures, subscribers are down in total on <b>${s.subscribers_down} of ${s.strategies}</b> strategies, and ${s.live_below_backtest} run at under half the return their backtest promised.`;
  const join = r => r.verdict === "OK" || r.verdict === "STAGGER";
  const show = r => FILTER === "all" || (FILTER === "join" ? join(r) : !join(r));
  const n = f => d.rows.filter(r => f === "all" || (f === "join" ? join(r) : !join(r))).length;
  $("#smartFilter").innerHTML = [["all", "All"], ["join", "Worth joining"], ["avoid", "Avoid for now"]]
    .map(([f, l]) => `<button data-filter="${f}" class="${FILTER === f ? "on" : ""}">${l} <span>${n(f)}</span></button>`).join("");
  $$("#smartFilter [data-filter]").forEach(b => b.onclick = () => { FILTER = b.dataset.filter; drawSmart(); });
  $("#smartTable").innerHTML = `<div class="slist">${d.rows.filter(show).map(r => `
    <button class="srow" data-id="${r.id}">
      <span class="sname">${esc(r.name)}<small>${r.live_days ? r.live_days + " days live" : "new"}</small></span>
      ${miniSpark(r.equity)}
      <span class="sret ${(r.live_annual_pct ?? 0) < 0 ? "red" : ""}">${r.live_annual_pct === undefined ? "–" : pct(r.live_annual_pct, 0)}<small>a year, live</small></span>
      <span class="verdict ${r.verdict}">${VERDICT[r.verdict]}</span>
    </button>`).join("")}</div>`;
  $$("#smartTable .srow").forEach(b => b.onclick = () => smartDetail(+b.dataset.id));
  const sel = d.rows.find(r => r.id === SELECTED && show(r)) || d.rows.find(show);
  if (sel) smartDetail(sel.id);
}
$("#runSmart").onclick = () => busy($("#runSmart"), $("#smartTable"), async () => {
  SMART = await api("/api/subscribe_smart?budget=" + encodeURIComponent($("#sBudget").value || 10000));
  drawSmart(); drawWatch();
});


// ---------- after you join: the watch ----------
const WSTATUS = {NORMAL: ["OK", "Normal for it"], UNUSUAL: ["STAGGER", "Outside its normal range"], OVER_BUDGET: ["AVOID", "Past your budget"]};
function watchPath(path, sim, flag) {
  const W = 520, H = 130, L = 44, R = 8, T = 8, B = 18;
  const floor = sim ? -sim.dd95 : null;
  const ys = path.concat([0], floor !== null ? [floor] : []);
  let lo = Math.min(...ys), hi = Math.max(...ys); if (hi === lo) hi = lo + 1;
  const x = i => L + i / Math.max(path.length - 1, 1) * (W - L - R), y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  let g = `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="var(--faint)"/>`;
  [lo, hi].forEach(v => g += `<text x="${L - 5}" y="${y(v) + 4}" text-anchor="end">${pct(v, 1)}</text>`);
  if (floor !== null) g += `<line x1="${L}" x2="${W - R}" y1="${y(floor)}" y2="${y(floor)}" stroke="var(--red)" stroke-dasharray="6 4"/><text x="${W - R}" y="${y(floor) + 13}" text-anchor="end">normal worst dip (1 in 20)</text>`;
  g += `<path d="${path.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join("")}" fill="none" stroke="${path.at(-1) < 0 ? "var(--red)" : "var(--green)"}" stroke-width="2"/>`;
  g += `<text x="${L}" y="${H - 3}">you joined</text><text x="${W - R}" y="${H - 3}" text-anchor="end">today</text>`;
  if (flag) { const fx = x(flag.day - 1), fy = y(path[flag.day - 1]);
    g += `<circle cx="${fx}" cy="${fy}" r="5" fill="var(--red)"/><text x="${fx + 8}" y="${fy - 8}" fill="var(--red)">warned here</text>`; }
  return `<svg class="spark" viewBox="0 0 ${W} ${H}">${g}</svg>`;
}
function watchCard(w) {
  if (w.error) return `<div class="pane"><b>${esc(w.name || "Strategy " + w.strategy_id)}</b>: ${esc(w.error)}</div>`;
  const [cls, label] = WSTATUS[w.status];
  return `<div class="pane watch">
    <div class="whead"><span class="verdict ${cls}">${label}</span><b>${esc(w.name)}</b>
      <span class="hint">₹${Math.round(w.amount_inr).toLocaleString("en-IN")}, ${w.plan === "now" ? "all at once" : "in 3 parts"}, joined ${ist(w.joined)}</span>
      <button class="link" data-unwatch="${w.id}">Stop watching</button></div>
    <p class="answer">${esc(w.action)}</p>
    <div class="wgrid">
      <div>${w.path.length > 1 ? watchPath(w.path, w.sim, w.first_flag) : ""}</div>
      <dl class="facts tight">
        <div><dt>Your result</dt><dd class="${w.pnl_inr < 0 ? "red" : "teal"}">${w.pnl_inr < 0 ? "−" : "+"}₹${Math.abs(w.pnl_inr).toLocaleString("en-IN")}</dd><small>on ₹${w.deployed_inr.toLocaleString("en-IN")} in</small></div>
        <div><dt>Deepest dip since joining</dt><dd>${w.dip_pct.toFixed(1)}%</dd><small>${w.sim ? `normal is up to ${w.sim.dd95.toFixed(1)}%` : ""}</small></div>
        ${w.first_flag ? `<div><dt>We would have warned you</dt><dd>${new Date(w.first_flag.time * 1000).toLocaleDateString("en-IN", {day: "numeric", month: "short"})}</dd><small>at ${w.first_flag.pnl_inr < 0 ? "−" : "+"}₹${Math.abs(w.first_flag.pnl_inr).toLocaleString("en-IN")}</small></div>` : ""}
      </dl>
    </div>
    <details><summary>Why</summary><ol class="why">${w.lines.map(x => `<li>${esc(x)}</li>`).join("")}</ol>
    ${w.tranches.length > 1 ? `<table><tr><th>Part</th><th>Due</th><th>Amount</th><th>What happened</th></tr>${w.tranches.map(t => `<tr><td>${t.n}</td><td>${ist(t.due)}</td><td>₹${t.inr.toLocaleString("en-IN")}</td><td>${t.state === "in" ? "Added" : t.state === "skipped" ? "Skipped: " + esc(t.why) : "Upcoming"}</td></tr>`).join("")}</table>` : ""}</details>
  </div>`;
}
function bindWatch(el) {
  el.querySelectorAll("[data-unwatch]").forEach(b => b.onclick = async () => {
    await api(`/api/watch/${b.dataset.unwatch}/remove`, {}); b.closest(".card").remove(); });
}
async function drawWatch() {
  const subs = await api("/api/watch").then(r => r.watch).catch(() => []);
  $("#watchOut").innerHTML = subs.length ? subs.slice().reverse().map(watchCard).join("") : `<div class="card empty">Follow a strategy above. Pick a past join date to replay the watch on its real trades.</div>`;
  bindWatch($("#watchOut"));
}
function followForm(r) {
  const join = r.verdict === "OK" || r.verdict === "STAGGER";
  const amt = Math.max(1000, Math.round((r.max_amount_inr || 20000) / 1000) * 1000);
  return `<div class="follow">
    <div class="frow">
      <label>Amount ₹<input id="fAmt" type="number" value="${amt}" min="100" step="1000"></label>
      <label>Joining<select id="fPlan"><option value="parts"${r.verdict === "STAGGER" ? " selected" : ""}>in 3 parts</option><option value="now"${r.verdict === "STAGGER" ? "" : " selected"}>all at once</option></select></label>
      <label>On<input id="fDate" type="date" value="${new Date().toISOString().slice(0, 10)}"></label>
    </div>
    <button id="follow" class="${join ? "primary" : ""} wide">Watch it after I join</button>
    <p class="hint">It checks every new trade against what is normal for this strategy and tells you to hold, pause or exit. Pick a past date to replay that on its real trades.</p>
  </div>`;
}


// ---------- journey glue: followed strategies inside tonight's risk ----------
const COVERED = /^(BTCUSD|ETHUSD|[CP]-(BTC|ETH)-\d+-\d{6})$/;
async function drawTonightSubs() {
  const el = $("#tonightSubs");
  const subs = await api("/api/watch").then(r => r.watch).catch(() => []);
  if (!subs.length) { el.innerHTML = `<h2>Your strategies tonight</h2><p class="hint">You don't follow a Marketplace strategy yet. <a href="#" data-go="smart">Pick one in step 1</a>, or carry on with your own positions.</p>`; return; }
  el.innerHTML = `<h2>Your strategies tonight</h2>` + subs.filter(w => !w.error).map(w => {
    const legs = w.open_legs || [];
    const ok = legs.filter(l => COVERED.test(l.symbol) && l.lots);
    return `<div class="option"><b>${esc(w.name)}</b> <span class="hint">₹${Math.round(w.amount_inr).toLocaleString("en-IN")} · holds ${Math.round(w.night_share * 100)}% of its trades past midnight</span>
      ${legs.length ? `<p>Open right now${w.open_since ? " since " + ist(w.open_since) : ""}, scaled to your amount:</p>
        <table>${legs.map(l => `<tr><td>${l.lots < 0 ? "Short" : "Long"} ${Math.abs(l.lots)} × ${esc(l.symbol)}</td><td class="hint">${COVERED.test(l.symbol) ? "" : "not covered yet (BTC and ETH only)"}</td></tr>`).join("")}</table>
        ${ok.length ? `<button class="primary" data-addlegs='${esc(JSON.stringify(ok.map(l => ({symbol: l.symbol, lots: l.lots}))))}'>Add to tonight's positions</button>` : ""}`
      : `<p class="hint">No trade open right now, so it adds nothing to tonight yet.${w.usual ? ` It usually opens around <b>${w.usual.open_ist} IST</b> and holds about ${Math.round(w.usual.hold_hours)} hours${w.usual.overnight ? ", so expect it to be open while you sleep: check again before bed" : ""}. Its last trade started ${w.usual.days_since_last === 0 ? "today" : w.usual.days_since_last === 1 ? "yesterday" : w.usual.days_since_last + " days ago"}.` : " Check again before you sleep."}</p>`}</div>`;
  }).join("");
  el.querySelectorAll("[data-addlegs]").forEach(b => b.onclick = () => {
    for (const l of JSON.parse(b.dataset.addlegs)) {
      const have = positions.find(p => p.symbol === l.symbol);
      have ? have.lots += l.lots : positions.push({...l});
    }
    drawPositions(); b.disabled = true; b.textContent = "Added ✓";
  });
}

// ---------- For Delta ----------
async function drawDeltaValue() {
  const el = $("#deltaValue");
  if (!SMART) { el.innerHTML = `<p class="hint">Loading Delta's Marketplace data…</p>`; SMART = await api("/api/subscribe_smart?budget=10000").catch(() => null); }
  if (!SMART) { el.innerHTML = `<p class="red">Marketplace data unavailable right now.</p>`; return; }
  const rows = SMART.rows, n = x => Math.round(x).toLocaleString("en-US");
  const subs = rows.reduce((t, r) => t + (r.subscribers || 0), 0), aum = rows.reduce((t, r) => t + (r.aum_usd || 0), 0);
  const down = rows.filter(r => (r.subscriber_pnl_usd || 0) < 0);
  const lost = down.reduce((t, r) => t + r.subscriber_pnl_usd, 0);
  const downSubs = down.reduce((t, r) => t + (r.subscribers || 0), 0), downAum = down.reduce((t, r) => t + (r.aum_usd || 0), 0);
  const avoid = rows.filter(r => r.verdict === "AVOID" || r.verdict === "WAIT");
  el.innerHTML = `<div class="kpis big">
      <div class="kpi"><small>Traders copying Marketplace strategies</small><b>${n(subs)}</b></div>
      <div class="kpi"><small>Money copied</small><b>$${n(aum)}</b></div>
      <div class="kpi"><small>Copying a strategy whose subscribers are down</small><b class="red">${Math.round(downSubs / subs * 100)}%</b><span>${n(downSubs)} traders</span></div>
      <div class="kpi"><small>Their combined loss</small><b class="red">−$${n(-lost)}</b><span>Delta's own figure</span></div></div>
    ${marketCharts()}
    <h3>1 · Subscribe Guard keeps Marketplace money on Delta</h3>
    <p>A subscriber who loses money and does not know why usually leaves the Marketplace, and Delta loses the copied volume with them.
      Subscribe Guard steers new money away from the ${avoid.length} strategies it would not join today (holding $${n(avoid.reduce((t, r) => t + (r.aum_usd || 0), 0))}), sizes each subscription to the trader's budget, and warns early instead of after a deep drawdown.
      The badge sits on Delta's own Marketplace cards, so the trader never leaves Delta.</p>
    <h3>2 · Away Mode turns overnight fear into orders on Delta</h3>
    <p>Every protected night is new orders on Delta: stop orders on the perpetual that fill when they trigger (taker fees), or option hedges bought from the live book. Traders who can sleep with a position open keep their positions instead of closing them before bed. The calculator below uses your last hedge.</p>
    <h3>3 · Cheap to run</h3>
    <p>Python service on Delta's public and signed REST endpoints; one small model retrained in seconds on Delta's own candles; no database or GPU. Protection is Delta-native (stop orders), so it works even if Autopilot goes offline.</p>`;
}


// ---------- status strip, view switch, judge mode ----------
function drawStrip(s) {
  const sp = s.spots || {};
  $("#sLive").innerHTML = Object.keys(sp).length ? `<i class="dot ok"></i>Live Delta prices ${Object.entries(sp).map(([u, v]) => `<span class="tick">${u} <b>$${Math.round(v).toLocaleString("en-US")}</b></span>`).join("")}`
    : `<i class="dot bad"></i>Delta prices unavailable`;
  $("#sKey").innerHTML = s.can_send ? `<i class="dot ok"></i>Orders go to Delta testnet`
    : `<i class="dot warn"></i>Dry run: orders are built and signed, not sent`;
  $("#sOrder").innerHTML = s.last_order ? `Last order <b>#${s.last_order.id}</b>, ${ist(s.last_order.time)}` : "";
}
function setView(v) {
  document.body.classList.toggle("simple", v === "simple");
  $$("#viewSeg button").forEach(b => b.classList.toggle("on", b.dataset.view === v));
  try { localStorage.setItem("autopilot-view", v); } catch (e) {}
}
$$("#viewSeg button").forEach(b => b.onclick = () => setView(b.dataset.view));
setView("detailed");
$("#judge").onclick = e => { e.stopPropagation(); $("#judgeMenu").hidden = !$("#judgeMenu").hidden; };
document.addEventListener("click", e => { if (!e.target.closest(".judgewrap")) $("#judgeMenu").hidden = true; });
const wait = ms => new Promise(r => setTimeout(r, ms));
async function demo(kind) {
  $("#judgeMenu").hidden = true;
  if (kind === "broke") {
    go("smart");
    if (!SMART) { $("#runSmart").click(); for (let i = 0; i < 60 && !SMART; i++) await wait(250); }
    if (!SMART) return;
    // Real example: joined 18 Oct with ₹30,000; the watch flags it a week later, weeks before the 5 Dec loss.
    const pick = SMART.rows.find(r => /ETH Consistent Strangles/.test(r.name)) || SMART.rows.filter(r => r.live_pct !== undefined).sort((a, b) => a.live_pct - b.live_pct)[0];
    smartDetail(pick.id);
    $("#fDate").value = "2026-10-18"; $("#fAmt").value = 30000;
    $("#fPlan").value = "now";
    $("#follow").click();
  } else if (kind === "night" || kind === "fed") {
    go("away");
    if (kind === "night" || !positions.some(p => p.lots)) { $("#und").value = "BTC"; await fillContracts("#und", "#contract"); await preset("strangle"); }
    $("#budget").value = 1000;
    $$(".ev").forEach(c => c.checked = kind === "fed" && c.value === "FOMC");
    $("#arm").click();
  } else if (kind === "replay") {
    go("replay");
    $("#rUnd").value = "BTC"; $("#rDate").value = "2026-12-09"; $("#rCall").value = ""; $("#rPut").value = "";
    $("#runReplay").click();
  } else if (kind === "delta") go("value");
}
$$("[data-demo]").forEach(b => b.onclick = () => demo(b.dataset.demo));

// ---------- equation strips ----------
const cell = (label, big, sub, cls = "") => `<div class="eqc ${cls}"><small>${label}</small><b>${big}</b>${sub ? `<span>${sub}</span>` : ""}</div>`;
const arrow = `<span class="eqarrow">→</span>`;
function truthStrip(r) {
  const btBad = r.backtest_annual_pct && r.live_annual_pct !== undefined && r.live_annual_pct < r.backtest_annual_pct / 2;
  return `<div class="eq">
    ${cell("Delta's card, last 7 days", pct(r.last7_pct), `ranked #${r.rank_7d} of ${SMART.rows.length}`)}${arrow}
    ${cell("Backtest promised", r.backtest_annual_pct === null ? "–" : Math.round(r.backtest_annual_pct) + "%/yr", "")}${arrow}
    ${cell("Live since launch", pct(r.live_pct), r.live_days ? `in ${r.live_days} days` : "", btBad || (r.live_pct || 0) < 0 ? "bad" : "good")}${arrow}
    ${cell("Its subscribers", usd0(r.subscriber_pnl_usd), "in total, Delta's figure", (r.subscriber_pnl_usd || 0) < 0 ? "bad" : "good")}${arrow}
    ${cell("Subscribe Guard", VERDICT[r.verdict], esc(r.headline), "verdict " + r.verdict)}</div>`;
}
function budgetBar(before, after, budget) {
  const max = Math.max(before, after, budget) * 1.08, w = v => Math.min(100, v / max * 100).toFixed(1) + "%";
  return `<div class="bbar"><i style="width:${w(before)};background:var(--red);opacity:.45"></i><i style="width:${w(after)};background:${after <= budget ? "var(--green)" : "var(--amber)"}"></i><span class="tick" style="left:${w(budget)}"></span></div>
    `;
}


// ---------- Marketplace charts ----------
const short = n => n.replace(" - 2X Leverage", " 2×").replace("Option ", "");
function promiseChart(rows) {
  const data = rows.filter(r => r.backtest_annual_pct !== null && r.live_annual_pct !== undefined)
    .sort((a, b) => (b.backtest_annual_pct - b.live_annual_pct) - (a.backtest_annual_pct - a.live_annual_pct));
  const W = 640, L = 170, R = 56, T = 24, RH = 22, H = T + data.length * RH + 24;
  const lo = -60, hi = Math.max(100, ...data.map(r => r.backtest_annual_pct)) * 1.05;
  const x = v => L + (Math.max(lo, Math.min(hi, v)) - lo) / (hi - lo) * (W - L - R);
  let g = "";
  for (const v of [-50, 0, 50, 100, 150, 200, 250].filter(v => v <= hi))
    g += `<line x1="${x(v)}" x2="${x(v)}" y1="${T - 6}" y2="${H - 20}" stroke="var(--line)" ${v === 0 ? 'stroke-width="1.5" style="stroke:var(--faint)"' : ""}/><text x="${x(v)}" y="${H - 6}" text-anchor="middle">${v}%</text>`;
  data.forEach((r, i) => {
    const y = T + i * RH + RH / 2, liveC = r.live_annual_pct >= 10 ? "var(--green)" : "var(--red)";
    const clipped = r.live_annual_pct < lo;
    g += `<g class="hov"><title>${esc(r.name)}: backtest ${Math.round(r.backtest_annual_pct)}%/yr, live ${Math.round(r.live_annual_pct)}%/yr over ${r.live_days} days</title>
      <rect x="0" y="${y - RH / 2}" width="${W}" height="${RH}" fill="transparent"/>
      <text x="${L - 8}" y="${y + 4}" text-anchor="end" class="lab">${esc(short(r.name))}</text>
      <line x1="${x(r.live_annual_pct)}" x2="${x(r.backtest_annual_pct)}" y1="${y}" y2="${y}" stroke="var(--line2)" stroke-width="3" stroke-linecap="round"/>
      <circle cx="${x(r.backtest_annual_pct)}" cy="${y}" r="5" fill="var(--amber)"/>
      <circle cx="${x(r.live_annual_pct)}" cy="${y}" r="5" fill="${liveC}"/>
      <text x="${x(r.backtest_annual_pct) + 9}" y="${y + 4}" class="val">${clipped ? "◂ live " + Math.round(r.live_annual_pct) + "%/yr" : ""}</text></g>`;
  });
  return `<svg class="mchart" viewBox="0 0 ${W} ${H}">${g}</svg>
    <div class="legend"><span><i style="background:var(--amber);height:8px;width:8px;border-radius:50%"></i>Backtest promise (%/yr)</span><span><i style="background:var(--green);height:8px;width:8px;border-radius:50%"></i>Live, 10%/yr or more</span><span><i style="background:var(--red);height:8px;width:8px;border-radius:50%"></i>Live, under 10%/yr</span></div>`;
}
function subsChart(rows) {
  const data = rows.filter(r => r.subscriber_pnl_usd !== null).sort((a, b) => a.subscriber_pnl_usd - b.subscriber_pnl_usd);
  const W = 640, L = 170, R = 70, T = 10, RH = 22, H = T + data.length * RH + 10;
  const m = Math.max(...data.map(r => Math.abs(r.subscriber_pnl_usd))), mid = L + (W - L - R) / 2;
  const x = v => mid + v / m * (W - L - R) / 2;
  let g = `<line x1="${mid}" x2="${mid}" y1="${T - 4}" y2="${H - 6}" style="stroke:var(--faint)"/>`;
  data.forEach((r, i) => {
    const v = r.subscriber_pnl_usd, y = T + i * RH, neg = v < 0, x0 = Math.min(x(v), mid), w = Math.max(2, Math.abs(x(v) - mid));
    g += `<g class="hov"><title>${esc(r.name)}: ${r.subscribers} subscribers, ${usd0(v)} in total (Delta's figure)</title>
      <rect x="0" y="${y}" width="${W}" height="${RH}" fill="transparent"/>
      <text x="${L - 8}" y="${y + RH / 2 + 4}" text-anchor="end" class="lab">${esc(short(r.name))}</text>
      <rect x="${x0}" y="${y + 4}" width="${w}" height="${RH - 8}" rx="3" fill="${neg ? "var(--red)" : "var(--green)"}"/>
      <text x="${neg ? x0 - 6 : x0 + w + 6}" y="${y + RH / 2 + 4}" text-anchor="${neg ? "end" : "start"}" class="val">${usd0(v)}</text></g>`;
  });
  return `<svg class="mchart" viewBox="0 0 ${W} ${H}">${g}</svg>`;
}
function miniSpark(eq) {
  if (!eq || eq.length < 2) return "";
  const W = 90, H = 26, lo = Math.min(0, ...eq), hi = Math.max(0, ...eq) || 1, n = eq.length;
  const step = Math.max(1, Math.floor(n / 60)), pts = eq.filter((_, i) => i % step === 0 || i === n - 1);
  const d = pts.map((v, i) => (i ? "L" : "M") + (i / (pts.length - 1) * W).toFixed(1) + " " + (H - 2 - (v - lo) / (hi - lo) * (H - 4)).toFixed(1)).join("");
  const z = (H - 2 - (0 - lo) / (hi - lo) * (H - 4)).toFixed(1);
  return `<svg class="mini" viewBox="0 0 ${W} ${H}"><line x1="0" x2="${W}" y1="${z}" y2="${z}" style="stroke:var(--line2)" stroke-dasharray="2 2"/><path d="${d}" fill="none" stroke="${eq.at(-1) < 0 ? "var(--red)" : "var(--green)"}" stroke-width="1.6"/></svg>`;
}
function marketCharts() {
  return `<div class="grid2">
    <div class="card"><h2>Promise vs reality</h2><p class="hint">Each strategy's backtest return next to what it has made live, both per year. Most live dots sit far to the left of the promise.</p>${promiseChart(SMART.rows)}</div>
    <div class="card"><h2>What subscribers actually made</h2><p class="hint">Delta's own total P&L for each strategy's subscribers. Red bars: subscribers lost money in total.</p>${subsChart(SMART.rows)}</div></div>`;
}
let FILTER = "all", SELECTED = null;


// ---------- heat-map, quick chips, guide ----------
function drawHeat() {
  if (!SMART) return;
  const rows = SMART.rows.slice().sort((a, b) => (b.live_annual_pct ?? -999) - (a.live_annual_pct ?? -999));
  const col = v => v === undefined || v === null ? "var(--panel2)"
    : v >= 10 ? `color-mix(in srgb, var(--green) ${Math.min(70, 18 + v / 2)}%, var(--panel))`
    : v >= 0 ? `color-mix(in srgb, var(--amber) 28%, var(--panel))`
    : `color-mix(in srgb, var(--red) ${Math.min(70, 22 + -v / 2)}%, var(--panel))`;
  $("#heat").innerHTML = rows.map(r => `<button class="tile" data-tile="${r.id}" style="background:${col(r.live_annual_pct)}" title="${esc(r.name)}: ${VERDICT[r.verdict]}">
    <span class="tn">${esc(short(r.name))}</span><b>${r.live_annual_pct === undefined ? "new" : pct(r.live_annual_pct, 0) + "/yr"}</b>
    <span class="tv">${VERDICT[r.verdict]}</span></button>`).join("");
  $$("#heat [data-tile]").forEach(t => t.onclick = () => { FILTER = "all"; drawSmart(); smartDetail(+t.dataset.tile); $("#smartDetail").scrollIntoView({behavior: "smooth", block: "start"}); });
}
$$(".qchips").forEach(g => g.querySelectorAll("button").forEach(b => b.onclick = () => {
  $("#" + g.dataset.for).value = b.textContent.replace(/,/g, "");
  g.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
  if (g.dataset.run) $("#" + g.dataset.run).click();
}));
document.addEventListener("click", e => {
  if (e.target.closest("[data-guide]")) $("#guide").hidden = false;
  if (e.target.closest("[data-guide-close]") || e.target.id === "guide") $("#guide").hidden = true;
  const sc = e.target.closest("[data-scroll]"); if (sc) $("#" + sc.dataset.scroll).scrollIntoView({behavior: "smooth", block: "start"});
});
document.addEventListener("keydown", e => { if (e.key === "Escape") $("#guide").hidden = true; });

// ---------- boot ----------
function go(tab) {
  $$("#tabs button").forEach(x => x.classList.toggle("on", x.dataset.tab === tab));
  $$(".tab").forEach(t => t.hidden = t.id !== tab);
  window.scrollTo({top: 0, behavior: "smooth"});
  if (tab === "away") drawTonightSubs();
  if (tab === "brief") $("#loadBrief").click();
  if (tab === "value") { drawDeltaValue(); drawValue(); }
}
const done = tab => { const b = $(`#tabs button[data-tab="${tab}"]`); if (b) b.classList.add("done"); };
$$("#tabs button").forEach(b => b.onclick = () => go(b.dataset.tab));
document.addEventListener("click", e => { const t = e.target.closest("[data-go]"); if (t) { if (t.closest("#smart")) done("smart"); go(t.dataset.go); } });
async function status() {
  try {
    const s = await api("/api/status");
    INR = s.inr_per_usd;
    $("#badges").innerHTML = [
      s.ready ? `<span class="good">Model ready</span>` : `<span class="warn">Model training…</span>`,
      s.upcoming_events[0] ? `<span>Next event: ${s.upcoming_events[0].name} ${ist(s.upcoming_events[0].time)}</span>` : ""].join("");
    drawStrip(s);
    clearTimeout(window.__stripT); window.__stripT = setTimeout(status, s.ready ? 15000 : 3000);
    if (!s.ready) return;
    const m = s.model;
    $("#modelCard").innerHTML = `<p class="hint">Target: the real move stays inside the predicted bound ${m.target_coverage * 100}% of the time. Tested on ${m.test_rows.toLocaleString()} windows from ${ist(m.test_from)} to ${ist(m.test_to)}, none used in training.</p>
      <table><tr><th></th><th>Coverage (model)</th><th>Coverage (volatility-only baseline)</th><th>Avg bound (model / baseline)</th><th>Pinball loss (model / baseline, lower is better)</th></tr>
      ${["up", "down"].map(k => `<tr><td>${k} move</td><td>${(m[k].coverage * 100).toFixed(1)}%</td><td>${(m[k].baseline_coverage * 100).toFixed(1)}%</td><td>${m[k].avg_move_pct.toFixed(2)}% / ${m[k].baseline_avg_move_pct.toFixed(2)}%</td><td>${m[k].pinball.toFixed(4)} / ${m[k].baseline_pinball.toFixed(4)}</td></tr>`).join("")}</table>`;
  } catch { setTimeout(status, 3000); }
}
$("#und").onchange = () => fillContracts("#und", "#contract");
$("#bUnd").onchange = () => fillContracts("#bUnd", "#bContract");
$("#hook").textContent = location.origin + "/api/webhook/tradingview";
drawPositions(); drawValue(); status();
$("#runSmart").click();
fillContracts("#und", "#contract").then(() => preset("strangle")).catch(e => $("#account").textContent = e.message);
fillContracts("#bUnd", "#bContract").catch(() => {});

// light / dark theme
(function(){
  const root = document.documentElement, KEY = "autopilot-theme";
  const set = t => { root.dataset.theme = t; try { localStorage.setItem(KEY, t); } catch (e) {} const b = document.getElementById("theme"); if (b) b.textContent = t === "dark" ? "Light" : "Dark"; };
  let t = "dark"; try { t = localStorage.getItem(KEY) || "dark"; } catch (e) {}
  set(t);
  document.addEventListener("click", e => { if (e.target.id === "theme") set(root.dataset.theme === "dark" ? "light" : "dark"); });
})();
