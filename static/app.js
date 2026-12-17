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
    g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#e6e0d2"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${inr(v)}</text>`;
    const xv = xs[0] + (xs.at(-1) - xs[0]) * i / 4;
    g += `<text x="${x(xv)}" y="${H - 8}" text-anchor="${i === 0 ? "start" : i === 4 ? "end" : "middle"}">${xfmt(xv)}</text>`;
  }
  g += `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="#a49d8e"/>`;
  if (budget !== undefined) g += `<line x1="${L}" x2="${W - R}" y1="${y(-budget)}" y2="${y(-budget)}" stroke="#b93a2c" stroke-dasharray="6 4"/><text x="${W - R}" y="${y(-budget) - 4}" text-anchor="end">your budget</text>`;
  for (const s of series)
    g += `<polyline fill="none" stroke="${s.color}" stroke-width="2.5" points="${s.y.map((v, i) => `${x(xs[i]).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}"/>`;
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

const ACTION = {NO_ACTION: "No hedge needed", HEDGE: "Hedge tonight", RESIZE: "Reduce size", PAUSE: "Pause new entries"};

function resultCard(u) {
  const p = u.prediction, a = u.assessment, h = a.hedge, r = a.resize;
  const series = [{name: "Your positions", color: "#b93a2c", y: a.curve}];
  if (h && a.action === "HEDGE") series.push({name: "With hedge", color: "#1c6b5e", y: h.curve});
  if (r && a.action !== "NO_ACTION") series.push({name: `After closing ${r.close_pct}%`, color: "#a86a00", y: r.curve});
  let options = "";
  if (h && a.action === "HEDGE") options += `<div class="option best"><b>Recommended: hedge for ${inr(h.upfront_usd)}, cap at ${inr(h.worst_usd)}</b>
    <table>${h.legs.map(l => `<tr><td>Buy ${l.lots} × ${esc(l.symbol)}</td><td>limit $${l.price}</td><td>${inr(l.premium_usd)}</td></tr>`).join("")}</table>
    <p class="hint">Cost if nothing happens ≈ ${inr(h.quiet_cost_usd)}. Twice the expected move: ${inr(a.stress_usd)} → ${inr(h.stress_usd)}.</p>
    <button class="primary" data-plan="${h.plan_id}">Place hedge</button></div>`;
  if (r && (a.action === "HEDGE" || a.action === "RESIZE")) options += `<div class="option ${a.action === "RESIZE" ? "best" : ""}"><b>${a.action === "RESIZE" ? "Recommended: " : "Or "}close ${r.close_pct}% (reduce-only), worst case ${inr(r.worst_usd)}</b>
    <table>${r.legs.map(l => `<tr><td>${l.lots > 0 ? "Buy" : "Sell"} ${Math.abs(l.lots)} × ${esc(l.symbol)}</td><td>limit $${l.price}</td></tr>`).join("")}</table>
    <button data-plan="${r.plan_id}">Place reduce-only orders</button></div>`;
  return `<div class="card">
    <span class="tag ${a.action}">${ACTION[a.action]}</span> <b>${u.underlying}</b> <span class="hint">spot $${a.spot.toLocaleString()}</span>
    <div class="stats">
      <div class="stat"><small>Worst plausible loss by morning</small><b class="${a.worst_usd > u.budget_usd ? "red" : "teal"}">${inr(a.worst_usd)}</b></div>
      <div class="stat"><small>Model move range (95%)</small><b>−${(p.down * 100).toFixed(1)}% / +${(p.up * 100).toFixed(1)}%</b></div>
      <div class="stat"><small>If the move is 2× bigger</small><b>${inr(a.stress_usd)}</b></div>
    </div>
    <p class="hint">Why this range: 24h annualised volatility ${(p.annual_vol * 100).toFixed(0)}%, IV jump tested +${(u.iv_shock * 100).toFixed(0)}%.
      ${u.implied_move ? `Cross-check: Delta's option prices imply about ±${(u.implied_move * 100).toFixed(1)}% (2σ).` : ""}
      Biggest drivers: ${p.drivers.map(d => `${d.name} (${d.effect > 0 ? "+" : ""}${d.effect.toFixed(2)} pts)`).join(", ")}.
      ${p.events.concat(p.forced_events.map(n => ({name: n}))).map(e => `<b class="amber">${e.name} in window.</b>`).join(" ")}
      ${p.unsure.map(x => `<b class="red">Unsure: ${esc(x)}.</b>`).join(" ")}</p>
    ${chart(a.moves, series, {xfmt: v => (v > 0 ? "+" : "") + v.toFixed(1) + "%", budget: u.budget_usd})}
    ${a.hedge_info ? `<p class="hint">Searched ${a.hedge_info.considered.toLocaleString()} hedge combinations from the live order book; skipped ${a.hedge_info.skipped_thin} thin strikes.</p>` : ""}
    ${options}</div>`;
}

$("#arm").onclick = () => busy($("#arm"), $("#result"), async () => {
  if (!positions.some(p => p.lots)) throw new Error("Add at least one position first.");
  $("#result").innerHTML = `<div class="card empty">Reading Delta's live option chain and running the model…</div>`;
  const d = await api("/api/away", scenario());
  session = d.session_id;
  lastHedge = d.results.map(u => u.assessment.hedge).find(h => h && h.legs) || lastHedge;
  const worst = d.results.reduce((s, u) => s + u.assessment.worst_usd, 0);
  $("#result").innerHTML = `<div class="card"><h2>Until ${ist(d.wake)}</h2>
      <div class="big ${worst > d.budget_usd ? "red" : "teal"}">${inr(worst)}</div>
      <p>${esc(d.explanation)}</p><p class="hint">Explanation source: ${esc(d.explanation_source)}. Budget ${inr(d.budget_usd)}.</p></div>`
    + d.results.map(resultCard).join("") + `<div id="orders"></div>`;
  drawValue();
});

function orderReport(results) {
  return results.map(r => r.mode === "testnet" && r.ok
    ? `<p class="teal">✔ Testnet order ${r.order_id} (${esc(r.state)}): ${r.sent.side} ${r.sent.size} ${esc(r.sent.product_symbol)} @ ${r.sent.limit_price}. ${r.note ? esc(r.note) : ""}</p>`
    : `${r.ok ? '<p class="amber">Dry run: signed request built, nothing sent.</p>' : `<p class="red">Testnet refused: ${esc(r.error)}</p>`}<pre>${esc(JSON.stringify(r.request, null, 2))}</pre>`).join("");
}
document.addEventListener("click", e => {
  const id = e.target.dataset.plan;
  if (!id) return;
  const box = document.createElement("div");
  e.target.after(box);
  e.target.disabled = true;
  api("/api/execute?session_id=" + encodeURIComponent(session), {plan_id: id})
    .then(d => box.innerHTML = orderReport(d.results))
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
  if (!session) throw new Error("Arm Away Mode first (tab 1), then come back here.");
  const d = await api("/api/brief/" + session);
  $("#briefOut").innerHTML = `<div class="stats">
    <div class="stat"><small>Since ${ist(d.armed_at)}</small><b class="${d.pnl_usd < 0 ? "red" : "teal"}">${inr(d.pnl_usd)}</b></div>
    <div class="stat"><small>Hedge P&L (paper in dry run)</small><b>${inr(d.hedge_pnl_usd)}</b></div>
    <div class="stat"><small>Minutes elapsed</small><b>${Math.round((d.now - d.armed_at) / 60)}</b></div></div>
    <table><tr><th>Contract</th><th>Lots</th><th>Price then → now</th><th>Underlying then → now</th><th>P&L</th></tr>
    ${d.legs.map(l => `<tr><td>${esc(l.symbol)}</td><td>${l.lots}</td><td>$${l.mark_then.toFixed(2)} → $${l.mark_now.toFixed(2)}</td><td>$${l.spot_then} → $${l.spot_now}</td><td>${inr(l.pnl_usd)}</td></tr>`).join("")}</table>
    <h3>What Autopilot did and why</h3>${d.log.map(x => `<p><span class="hint">${ist(x.time)}</span> ${esc(x.text)}</p>`).join("")}`;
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
  const series = [{name: "Unhedged", color: "#b93a2c", y: d.naked}];
  if (d.hedged) series.push({name: "With Autopilot's hedge", color: "#1c6b5e", y: d.hedged});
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
  const colors = ["#b93a2c", "#a86a00", "#1c6b5e", "#7b5ea7", "#8a857a"];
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

// ---------- boot ----------
$$("#tabs button").forEach(b => b.onclick = () => {
  $$("#tabs button").forEach(x => x.classList.toggle("on", x === b));
  $$(".tab").forEach(t => t.hidden = t.id !== b.dataset.tab);
});
async function status() {
  try {
    const s = await api("/api/status");
    INR = s.inr_per_usd;
    $("#badges").innerHTML = [
      s.ready ? `<span class="good">Model ready</span>` : `<span class="warn">Model training…</span>`,
      `<span class="good">Live Delta market data</span>`,
      s.has_key ? `<span class="good">API key loaded</span>` : `<span class="warn">No API key</span>`,
      s.can_send ? `<span class="good">Orders: Delta testnet</span>` : `<span class="warn">Orders: dry run</span>`,
      s.upcoming_events[0] ? `<span>Next event: ${s.upcoming_events[0].name} ${ist(s.upcoming_events[0].time)}</span>` : ""].join("");
    if (!s.ready) return setTimeout(status, 3000);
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
fillContracts("#und", "#contract").then(() => preset("strangle")).catch(e => $("#account").textContent = e.message);
fillContracts("#bUnd", "#bContract").catch(() => {});
