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
  for (let i = 0; i <= 4; i++) {
    const v = lo + (hi - lo) * i / 4;
    g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${inr(v)}</text>`;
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
  const p = u.prediction, a = u.assessment, h = a.hedge, r = a.resize;
  const series = [{name: "Your positions", color: "var(--red)", y: a.curve}];
  if (h && a.action === "HEDGE") series.push({name: "With hedge", color: "var(--green)", y: h.curve});
  if (r && a.action !== "NO_ACTION") series.push({name: `After closing ${r.close_pct}%`, color: "var(--amber)", y: r.curve});
  let options = "";
  const n = a.night_plan, recNP = a.recommend === "NIGHT_PLAN";
  if (n && n.meets_budget && a.action === "HEDGE") options += `<div class="option ${recNP ? "best" : "detail"}"><b>${recNP ? "Recommended: " : "Or "}Night Plan: stop orders on Delta, ₹0 unless the price moves</b>
    <table>${n.legs.map(l => `<tr><td>${l.side === "sell" ? "Sell" : "Buy"} ${l.lots} × ${esc(l.symbol)}</td><td>if price ${l.side === "sell" ? "falls to" : "rises to"} $${l.stop_price.toLocaleString()} (${l.trigger_pct > 0 ? "+" : ""}${l.trigger_pct.toFixed(1)}%)</td></tr>`).join("")}</table>
    <p class="hint">Worst case ${inr(n.worst_usd)} on a steady move · ${inr(n.whipsaw_usd)} if a stop fires and the price turns back · ${inr(n.gap_worst_usd)} if the price jumps 1.5% through a trigger. The protection waits on Delta, so it works even if this app is offline.</p>
    <button class="primary" data-plan="${n.plan_id}">Place Night Plan on Delta</button> <button data-cancel="${n.plan_id}">Cancel plan</button></div>`;
  if (a.recommend_reason && a.action === "HEDGE") options = `<p><b>Why this choice:</b> ${esc(a.recommend_reason)}</p>` + options;
  if (options) options += `<p class="hint simple-only">Switch to <b>Detailed</b> (top right) to see the other options, the chart and the model's reasoning.</p>`;
  if (h && h.meets_budget && a.action === "HEDGE") options += `<div class="option ${recNP ? "detail" : "best"}"><b>${recNP ? "Or " : "Recommended: "}option hedge for ${inr(h.upfront_usd)}, cap at ${inr(h.worst_usd)}</b>
    <table>${h.legs.map(l => `<tr><td>Buy ${l.lots} × ${esc(l.symbol)}</td><td>limit ${px(l.price)}</td><td>${inr(l.premium_usd)}</td></tr>`).join("")}</table>
    <p class="hint">Cost if nothing happens ≈ ${inr(h.quiet_cost_usd)}. Twice the expected move: ${inr(a.stress_usd)} → ${inr(h.stress_usd)}.</p>
    <button class="primary" data-plan="${h.plan_id}">Place hedge</button></div>`;
  if (r && (a.action === "HEDGE" || a.action === "RESIZE")) options += `<div class="option ${a.action === "RESIZE" ? "best" : "detail"}"><b>${a.action === "RESIZE" ? "Recommended: " : "Or "}close ${r.close_pct}% (reduce-only), worst case ${inr(r.worst_usd)}</b>
    <table>${r.legs.map(l => `<tr><td>${l.lots > 0 ? "Buy" : "Sell"} ${Math.abs(l.lots)} × ${esc(l.symbol)}</td><td>limit ${px(l.price)}</td></tr>`).join("")}</table>
    <button data-plan="${r.plan_id}">Place reduce-only orders</button></div>`;
  return `<div class="card">
    <span class="tag ${a.action}">${ACTION[a.action]}</span> <b>${u.underlying}</b> <span class="hint">spot $${a.spot.toLocaleString()}</span>
    <div class="stats">
      <div class="stat"><small>Worst plausible loss by morning</small><b class="${a.worst_usd > u.budget_usd ? "red" : "teal"}">${inr(a.worst_usd)}</b></div>
      <div class="stat"><small>Model move range (95%)</small><b>−${(p.down * 100).toFixed(1)}% / +${(p.up * 100).toFixed(1)}%</b></div>
      <div class="stat"><small>If the move is 2× bigger</small><b>${inr(a.stress_usd)}</b></div>
    </div>
    <details class="detail"><summary>Why this range?</summary><p class="hint">24h annualised volatility ${(p.annual_vol * 100).toFixed(0)}%, IV jump tested +${(u.iv_shock * 100).toFixed(0)}%.
      ${u.implied_move ? `Cross-check: Delta's option prices imply about ±${(u.implied_move * 100).toFixed(1)}% (2σ).` : ""}
      Biggest drivers: ${p.drivers.map(d => `${d.name} (${d.effect > 0 ? "+" : ""}${d.effect.toFixed(2)} pts)`).join(", ")}.
      ${p.events.concat(p.forced_events.map(n => ({name: n}))).map(e => `<b class="amber">${e.name} in window.</b>`).join(" ")}
      ${p.unsure.map(x => `<b class="red">Unsure: ${esc(x)}.</b>`).join(" ")}</p></details>
    <div class="detail">${chart(a.moves, series, {xfmt: v => (v > 0 ? "+" : "") + v.toFixed(1) + "%", budget: u.budget_usd})}</div>
    ${a.hedge_info ? `<p class="hint detail">Searched ${a.hedge_info.considered.toLocaleString()} hedge combinations from the live order book; skipped ${a.hedge_info.skipped_thin} thin strikes.</p>` : ""}
    ${options}</div>`;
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
  $("#result").innerHTML = `<div class="card">
      <p class="hint">${positions.filter(p => p.lots).length} position(s) · until ${ist(d.wake)}</p>
      <div class="eq">
        ${cell("Worst plausible loss tonight", inr(worst), "if you do nothing", worst > d.budget_usd ? "bad" : "good")}${arrow}
        ${cell("With the recommendation", inr(after), rec ? "worst case" : "nothing to add", after <= d.budget_usd ? "good" : "bad")}${arrow}
        ${cell("Your budget", inr(d.budget_usd), after <= d.budget_usd ? "✓ fits" : "✗ still over", "")}${arrow}
        ${cell("Autopilot decides", decision[0], decision[1], "verdict " + decision[2])}</div>
      ${budgetBar(worst, after, d.budget_usd)}
      <p><b>${esc(recText)}</b></p>
      <details><summary>Why? The full reasoning</summary><p>${esc(d.explanation)}</p><p class="hint">${src}.</p></details></div>`
    + d.results.map(resultCard).join("") + `<div id="orders"></div>`;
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
  $("#botOut").insertAdjacentHTML("afterbegin", `<div class="card"><span class="tag ${d.verdict}">${d.verdict}</span>
    <b>${$("#bSide").value} ${d.requested_lots} × ${esc($("#bContract").value)}</b>
    <p>${esc(d.reason)}. ${d.verdict === "CAP" ? `Sending ${d.lots} lots instead.` : ""}</p>
    <p class="hint">Worst overnight loss: ${inr(d.worst_before_usd)} now → ${inr(d.worst_after_usd)} after. Budget ${inr($("#budget").value / INR)}.</p>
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
  const worstSeen = -Math.min(...d.naked);
  $("#replayOut").innerHTML = `<div class="card"><h2>${ist(d.arm)} → ${ist(d.wake)}</h2>
      <span class="tag ${a.action}">${ACTION[a.action]}</span><p>${esc(d.explanation)}</p>
      <div class="stats">
        <div class="stat"><small>Predicted worst loss</small><b>${inr(a.worst_usd)}</b></div>
        <div class="stat"><small>Deepest loss that night</small><b>${inr(worstSeen)}</b></div>
        <div class="stat"><small>Actual move</small><b>−${(d.actual.down * 100).toFixed(1)}% / +${(d.actual.up * 100).toFixed(1)}%</b></div></div>
      ${chart(d.times, series, {xfmt: ist, budget: d.budget_usd})}</div>
    <div class="card"><h2>Morning brief</h2>
      <p>Worst moment: <b class="red">${inr(Math.min(...d.naked))}</b> unhedged at ${ist(d.times[d.naked.indexOf(Math.min(...d.naked))])}. ${d.underlying} moved ${(d.actual.close * 100).toFixed(2)}% while you slept. Unhedged, you woke to <b class="${end < 0 ? "red" : "teal"}">${inr(end)}</b>.
      ${endH !== null ? `With the hedge: <b class="${endH < 0 ? "red" : "teal"}">${inr(endH)}</b>, so the hedge ${d.hedge_pnl_usd >= 0 ? "saved" : "cost"} ${inr(Math.abs(d.hedge_pnl_usd))}.` : "Autopilot added no hedge."}</p>
      <table><tr><th>Contract</th><th>Lots</th><th>At bedtime</th><th>At wake-up</th></tr>
      ${d.position.map(p => `<tr><td>${esc(p.symbol)}</td><td>${p.lots}</td><td>$${p.mark_then.toFixed(2)}</td><td>$${p.mark_wake.toFixed(2)}</td></tr>`).join("")}</table>
      <p class="hint">Position is rebuilt from the strikes you chose. Hedge fills assume a 3% half-spread because past order books are not published.</p></div>`;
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
function drawValue() {
  if (!lastHedge) { $("#valueOut").innerHTML = `<p class="hint">Arm Away Mode on a position that breaks its budget to get a real hedge size.</p>`; return; }
  const fees = lastHedge.legs.reduce((s, l) => s + l.fees_usd, 0);
  const notional = lastHedge.legs.reduce((s, l) => s + l.notional_usd, 0) * 2;
  const hedges = +$("#nTraders").value * $("#flagPct").value / 100 * $("#takePct").value / 100 * 365;
  const crore = usd => "₹" + (usd * INR / 1e7).toFixed(2) + " cr";
  $("#valueOut").innerHTML = `<div class="stat"><small>Extra hedge orders a year</small><b>${Math.round(hedges * lastHedge.legs.length * 2).toLocaleString("en-IN")}</b></div>
    <div class="stat"><small>Extra options volume (notional)</small><b>${crore(notional * hedges)}</b></div>
    <div class="stat"><small>Extra fee revenue (excl. GST)</small><b>${crore(fees * hedges)}</b></div>
    <div class="stat"><small>Per hedge (entry + exit)</small><b>${inr(fees)} fees</b></div>`;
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
  const r = SMART.rows.find(x => x.id === id);
  $$("#smartTable tr.pick").forEach(tr => tr.classList.toggle("sel", +tr.dataset.id === id));
  const sim = r.sim || {};
  $("#smartDetail").innerHTML = `<div class="card">
    <div class="row"><span class="tag ${r.verdict}">${VERDICT[r.verdict]}</span><b>${esc(r.name)}</b><span class="hint">by ${esc(r.creator || "")} · ${(r.tags || []).slice(0, 3).map(esc).join(" · ")}</span></div>
    ${truthStrip(r)}
    ${r.equity ? spark(r.equity, r.backtest_annual_pct, r.live_days) : ""}
    <div class="stats detail">
      <div class="stat"><small>Live since launch</small><b>${pct(r.live_pct)}</b></div>
      <div class="stat"><small>Backtest headline</small><b>${r.backtest_annual_pct === null ? "–" : r.backtest_annual_pct.toFixed(0) + "%/yr"}</b></div>
      <div class="stat"><small>Subscribers in total</small><b class="${(r.subscriber_pnl_usd || 0) < 0 ? "red" : "teal"}">${usd0(r.subscriber_pnl_usd)}</b></div>
      ${r.max_amount_inr ? `<div class="stat"><small>Size for your budget</small><b>₹${r.max_amount_inr.toLocaleString("en-IN")}</b></div>` : ""}
    </div>
    <h3>Why this verdict</h3>
    <ol class="why">${r.reasons.map(x => `<li>${esc(x)}</li>`).join("")}</ol>
    ${r.verdict === "STAGGER" ? `<p class="hint">Join in parts: put a third in now and a third in each of the next two weeks. If it falls on the way, you buy that dip instead of buying the top.</p>` : ""}
    ${r.night_share > 0.3 ? `<p class="hint">It trades while you sleep. Away Mode can cap your other positions on those nights.</p>` : ""}
    ${followForm(r)}
    <p class="hint detail">Method: P&L per IST day from Delta's live trade list (per $1,000); 3,000 simulated 30-day months, resampling its own live days in 5-day blocks. Past live trades are evidence, not a promise.</p>
  </div>`;
  $("#follow").onclick = () => busy($("#follow"), $("#watchOut"), async () => {
    const d = $("#fDate").value ? Date.parse($("#fDate").value + "T10:00:00+05:30") / 1000 : null;
    const joined = d && d < Date.now() / 1000 - 3600 ? d : null;
    await api("/api/watch", {strategy_id: r.id, amount_inr: +$("#fAmt").value, budget_inr: +$("#sBudget").value || 10000, joined, plan: $("#fPlan").value});
    await drawWatch(); done("smart");
    $("#watchOut").scrollIntoView({behavior: "smooth"});
  });
}
function drawSmart() {
  const d = SMART, s = d.summary;
  $("#smartSrc").textContent = (d.source === "live" ? "Live from Delta · " : "Saved copy · ") + ist(d.fetched_at);
  const subs = d.rows.reduce((t, r) => t + (r.subscribers || 0), 0), aum = d.rows.reduce((t, r) => t + (r.aum_usd || 0), 0);
  $("#heroStats").innerHTML = `<div><small>Copied into these strategies</small><b>$${Math.round(aum).toLocaleString("en-US")}</b></div>
    <div><small>Traders copying</small><b>${subs.toLocaleString("en-IN")}</b></div>
    <div><small>Strategies where subscribers lost money</small><b class="red">${s.subscribers_down} of ${s.strategies}</b></div>`;
  $("#smartSummary").innerHTML = `
    <div class="stat"><small>Strategy up, subscribers down</small><b class="amber">${s.strategy_up_subs_down}</b></div>
    <div class="stat"><small>Live below half the backtest</small><b class="amber">${s.live_below_backtest} of ${s.strategies}</b></div>
    <div class="stat"><small>Verdicts today</small><b>${s.verdicts.OK + s.verdicts.STAGGER} join · ${s.verdicts.AVOID + s.verdicts.WAIT} avoid or wait</b></div>`;
  $("#smartCharts").innerHTML = marketCharts();
  const show = r => FILTER === "all" || (FILTER === "join" ? r.verdict === "OK" || r.verdict === "STAGGER" : r.verdict === "AVOID" || r.verdict === "WAIT");
  const cnt = f => d.rows.filter(r => f === "all" || (f === "join" ? r.verdict === "OK" || r.verdict === "STAGGER" : r.verdict === "AVOID" || r.verdict === "WAIT")).length;
  $("#smartTable").className = "";
  $("#smartTable").innerHTML = `<div class="chips">${[["all", "All"], ["join", "Worth joining"], ["avoid", "Avoid or wait"]].map(([f, l]) => `<button data-filter="${f}" class="${FILTER === f ? "on" : ""}">${l} <span>${cnt(f)}</span></button>`).join("")}</div>
    <table class="smart"><tr><th>#</th><th>Strategy</th><th>Live result</th><th>Delta 7-day rank</th><th>Verdict</th><th>Live</th><th>Backtest</th><th>Subscribers</th><th>Size for you</th></tr>
    ${d.rows.filter(show).map(r => `<tr class="pick" data-id="${r.id}"><td>${r.rank_smart}</td><td><b>${esc(r.name)}</b><br><span class="hint">${r.live_days} live days</span></td><td>${miniSpark(r.equity)}</td>
      <td>#${r.rank_7d} <span class="hint">(${pct(r.last7_pct)})</span></td><td><span class="tag ${r.verdict}">${VERDICT[r.verdict]}</span></td>
      <td>${pct(r.live_pct)}</td><td>${r.backtest_annual_pct === null ? "–" : r.backtest_annual_pct.toFixed(0) + "%/yr"}</td>
      <td class="${(r.subscriber_pnl_usd || 0) < 0 ? "red" : "teal"}">${usd0(r.subscriber_pnl_usd)}</td>
      <td>${r.max_amount_inr && r.verdict !== "AVOID" && r.verdict !== "WAIT" ? "₹" + r.max_amount_inr.toLocaleString("en-IN") : "–"}</td></tr>`).join("")}</table>`;
  $$("#smartTable tr.pick").forEach(tr => tr.onclick = () => smartDetail(+tr.dataset.id));
  $$("#smartTable [data-filter]").forEach(b => b.onclick = () => { FILTER = b.dataset.filter; drawSmart(); });
  const first = d.rows.find(show);
  if (first) smartDetail(first.id);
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
  if (floor !== null) g += `<line x1="${L}" x2="${W - R}" y1="${y(floor)}" y2="${y(floor)}" stroke="var(--red)" stroke-dasharray="6 4"/><text x="${W - R}" y="${y(floor) - 4}" text-anchor="end">normal worst dip (1 in 20)</text>`;
  g += `<path d="${path.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join("")}" fill="none" stroke="${path.at(-1) < 0 ? "var(--red)" : "var(--green)"}" stroke-width="2"/>`;
  g += `<text x="${L}" y="${H - 3}">you joined</text><text x="${W - R}" y="${H - 3}" text-anchor="end">today</text>`;
  if (flag) { const fx = x(flag.day - 1), fy = y(path[flag.day - 1]);
    g += `<circle cx="${fx}" cy="${fy}" r="5" fill="var(--red)"/><text x="${fx + 8}" y="${fy - 8}" fill="var(--red)">warned here</text>`; }
  return `<svg class="spark" viewBox="0 0 ${W} ${H}">${g}</svg>`;
}
function watchCard(w) {
  if (w.error) return `<div class="card"><b>${esc(w.name || "Strategy " + w.strategy_id)}</b>: ${esc(w.error)}</div>`;
  const [cls, label] = WSTATUS[w.status];
  return `<div class="card">
    <div class="row"><span class="tag ${cls}">${label}</span><b>${esc(w.name)}</b><span class="hint">₹${Math.round(w.amount_inr).toLocaleString("en-IN")} · ${w.plan === "now" ? "all at once" : "in 3 parts"} · joined ${ist(w.joined)}</span>
      <button class="link" data-unwatch="${w.id}">Stop watching</button></div>
    <p><b>${esc(w.action)}</b></p>
    ${w.path.length > 1 ? watchPath(w.path, w.sim, w.first_flag) : ""}
    <div class="stats">
      <div class="stat"><small>Your money in</small><b>₹${w.deployed_inr.toLocaleString("en-IN")}</b></div>
      <div class="stat"><small>Your P&L</small><b class="${w.pnl_inr < 0 ? "red" : "teal"}">${w.pnl_inr < 0 ? "−" : "+"}₹${Math.abs(w.pnl_inr).toLocaleString("en-IN")}</b></div>
      <div class="stat"><small>Dip since you joined</small><b>${w.dip_pct.toFixed(1)}%</b></div></div>
    <h3>Why</h3><ol class="why">${w.lines.map(x => `<li>${esc(x)}</li>`).join("")}</ol>
    ${w.tranches.length > 1 ? `<table class="detail"><tr><th>Part</th><th>Due</th><th>Amount</th><th>What happened</th></tr>${w.tranches.map(t => `<tr><td>${t.n}</td><td>${ist(t.due)}</td><td>₹${t.inr.toLocaleString("en-IN")}</td><td>${t.state === "in" ? "Added" : t.state === "skipped" ? "Skipped: " + esc(t.why) : "Upcoming"}</td></tr>`).join("")}</table>` : ""}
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
  const amt = Math.max(1000, Math.round((r.max_amount_inr || 20000) / 1000) * 1000);
  return `<h3>Joined it, or about to?</h3>
    <div class="row"><label class="inline">Amount ₹ <input id="fAmt" type="number" value="${amt}" min="100" step="1000"></label>
      <label class="inline">Joined on <input id="fDate" type="date" value="${new Date().toISOString().slice(0, 10)}"></label>
      <select id="fPlan"><option value="parts"${r.verdict === "STAGGER" ? " selected" : ""}>in 3 parts</option><option value="now"${r.verdict === "STAGGER" ? "" : " selected"}>all at once</option></select>
      <button id="follow" class="primary">Watch it for me</button></div>
    <p class="hint">Every check compares its new trades with what is normal for it, and tells you to hold, pause the next part, or exit. A past date replays this on its real trades.</p>`;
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
  const px = Object.entries(sp).map(([u, v]) => `${u} <b>$${Math.round(v).toLocaleString("en-US")}</b>`).join(" · ");
  $("#sLive").innerHTML = px ? `<i class="dot ok"></i>Live on Delta: ${px} · ${new Date(s.spots_at * 1000).toLocaleTimeString("en-IN", {timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit"})} IST`
    : `<i class="dot bad"></i>Delta prices unavailable`;
  $("#sKey").innerHTML = s.can_send ? `<i class="dot ok"></i>Orders go to <b>Delta testnet</b> with our key`
    : s.has_key ? `<i class="dot warn"></i>Key loaded · <b>dry run</b>: orders are signed, not sent`
    : `<i class="dot warn"></i><b>Dry run</b>: no API key here`;
  $("#sOrder").innerHTML = s.last_order ? `<i class="dot ok"></i>Last Delta order <b>#${s.last_order.id}</b> (${esc(s.last_order.kind)}, ${ist(s.last_order.time)})` : "";
}
function setView(v) {
  document.body.classList.toggle("simple", v === "simple");
  $$("#viewSeg button").forEach(b => b.classList.toggle("on", b.dataset.view === v));
  try { localStorage.setItem("autopilot-view", v); } catch (e) {}
}
$$("#viewSeg button").forEach(b => b.onclick = () => setView(b.dataset.view));
setView((() => { try { return localStorage.getItem("autopilot-view") || "simple"; } catch (e) { return "simple"; } })());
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
    <p class="hint">Faded red: worst case without protection · solid: with the recommendation · black tick: your budget</p>`;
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
      <text x="${x(r.backtest_annual_pct) + 9}" y="${y + 4}" class="val">${clipped ? "live " + Math.round(r.live_annual_pct) + "%/yr, off the scale ◂" : ""}</text></g>`;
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
let FILTER = "all";

// ---------- boot ----------
function go(tab) {
  $$("#tabs button").forEach(x => x.classList.toggle("on", x.dataset.tab === tab));
  $$(".tab").forEach(t => t.hidden = t.id !== tab);
  window.scrollTo({top: 0, behavior: "smooth"});
  if (tab === "away") drawTonightSubs();
  if (tab === "brief") $("#loadBrief").click();
  if (tab === "value") drawDeltaValue();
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
