// Delta Autopilot on Delta Exchange: a floating button that opens an explainable, step-by-step panel.
// Lives in a shadow root so Delta's styles cannot clash with it.
(() => {
  if (document.getElementById("delta-autopilot-root")) return;
  const host = document.createElement("div");
  host.id = "delta-autopilot-root";
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
  <style>:host{--panel:#16181f;--panel2:#1c1f27;--line:#2a2e39;--line2:#383d4b;--ink:#e8eaee;--mute:#8b92a1;--bg:#0b0c10;--accent:#3d8bff;--green:#2ebd85;--red:#f6465d;--amber:#f0b429}
    :host(.light){--panel:#fff;--panel2:#f0f1f4;--line:#e1e3e8;--line2:#cfd2d9;--ink:#14161c;--mute:#656c7a;--bg:#f4f5f7;--accent:#1f63e6;--green:#0e9f6e;--red:#e0253f;--amber:#b7791f}

    *{box-sizing:border-box;font-family:Inter,"Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums}
    .fab{position:fixed;right:18px;bottom:18px;z-index:2147483647;display:flex;align-items:center;gap:8px;background:var(--accent);color:#fff;border:0;border-radius:6px;padding:10px 16px;font-weight:600;font-size:13px;cursor:pointer;box-shadow:0 4px 16px #0008}
    .fab:hover{filter:brightness(1.1)}
    .fab svg{width:16px;height:16px}
    .panel{position:fixed;right:18px;bottom:66px;width:380px;max-width:calc(100vw - 36px);max-height:78vh;overflow:auto;z-index:2147483647;background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:6px;box-shadow:0 10px 36px #000a;padding:16px;font-size:12px;display:none}
    .panel.open{display:block}
    h3{margin:0 0 2px;font-size:15px;font-weight:600}.sub{color:var(--mute);margin:0 0 8px}
    label{display:block;color:var(--mute);margin:10px 0 4px;font-size:12px}
    input,select{width:100%;padding:8px 10px;border:1px solid var(--line2);border-radius:4px;font-size:12px;background:var(--panel2);color:var(--ink);outline:none}
    input:focus,select:focus{border-color:var(--accent)}
    button.go{width:100%;margin-top:12px;background:var(--accent);color:#fff;border:0;border-radius:4px;padding:10px;font-weight:600;cursor:pointer;font-size:12px}
    button.go:hover{filter:brightness(1.1)}
    button.alt{background:var(--panel2);color:var(--ink);border:1px solid var(--line2);font-weight:500}
    button.alt:hover{border-color:var(--accent);background:var(--panel2)}
    button:disabled{opacity:.45}
    .big{font-size:28px;font-weight:600;margin:10px 0 0;letter-spacing:-.5px}.red{color:var(--red)}.teal{color:var(--green)}
    .tag{display:inline-block;padding:2px 8px;border-radius:3px;font-weight:600;font-size:10px;text-transform:uppercase;letter-spacing:.4px;color:var(--green);background:color-mix(in srgb,var(--green) 15%,transparent)}
    .tag.HEDGE,.tag.RESIZE{color:var(--amber);background:color-mix(in srgb,var(--amber) 15%,transparent)}.tag.PAUSE{color:var(--red);background:color-mix(in srgb,var(--red) 15%,transparent)}
    .box{border:1px solid var(--line);border-radius:4px;padding:10px;margin-top:10px;background:var(--panel2)}
    .mute{color:var(--mute);font-size:11px}p{line-height:1.5}
    pre{background:var(--bg);color:var(--mute);padding:8px;border-radius:4px;font:10px/1.5 ui-monospace,Consolas,monospace;white-space:pre-wrap;word-break:break-all;border:1px solid var(--line)}
    table{width:100%;border-collapse:collapse}td{padding:4px 0;font-size:12px}
    .two{display:flex;gap:8px}.two>div{flex:1}
    .step{border:1px solid var(--line);border-radius:4px;padding:10px 10px 8px 40px;margin-top:10px;position:relative;background:var(--panel2)}
    .step .n{position:absolute;left:10px;top:10px;width:22px;height:22px;border-radius:50%;background:var(--accent);color:#fff;font-weight:700;font-size:12px;display:flex;align-items:center;justify-content:center}
    .step h4{margin:0 0 4px;font-size:13px}
    .amber{color:var(--amber)}
    details{margin-top:6px}summary{cursor:pointer;color:var(--accent);font-weight:600;font-size:12px}
    details ul{margin:6px 0 0;padding-left:16px}details li{margin:3px 0;font-size:12px}
  </style>
  <button class="fab" id="fab"><svg viewBox="0 0 26 26"><path d="M3 21 13 3l10 18z" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/><path d="M8.5 16.5h9" stroke="#2ebd85" stroke-width="2.4" stroke-linecap="round"/></svg>Autopilot</button>
  <div class="panel" id="panel">
    <h3>Autopilot</h3><p class="sub">Overnight risk guard for F&amp;O</p>
    <div class="two">
      <div><label>Most I can lose by morning (₹)</label><input id="budget" type="number" value="2000" min="1"></div>
      <div><label>Away until (IST)</label><input id="wake" type="time" value="08:00"></div>
    </div>
    <label>Autopilot server</label><select id="backend"></select>
    <button class="go" id="scan">Scan the connected Delta account</button>
    <button class="go alt" id="sample">No positions? Use a sample short strangle</button>
    <div id="out"></div>
  </div>`;
  const $ = s => root.querySelector(s);
  const send = m => new Promise(r => chrome.runtime.sendMessage(m, r));
  const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  let session = "", rate = 85;
  const inr = usd => (usd < 0 && Math.round(usd * rate) !== 0 ? "−" : "") + "₹" + Math.abs(Math.round(usd * rate)).toLocaleString("en-IN");
  const signed = usd => (usd >= 0 ? "+" : "") + inr(usd);
  const pct = x => (x * 100).toFixed(1) + "%";
  const ist = t => new Date(t * 1000).toLocaleString("en-IN", {timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"});

  function syncTheme() {
    const m = (getComputedStyle(document.body).backgroundColor || "").match(/\d+/g);
    const lum = m ? (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) : 0;
    host.classList.toggle("light", m && m.length >= 3 && lum > 150);
  }
  $("#fab").onclick = () => { syncTheme(); $("#panel").classList.toggle("open"); };
  send({ type: "getBackend" }).then(({ backend, hosts }) => {
    $("#backend").innerHTML = hosts.map(h => `<option ${h === backend ? "selected" : ""}>${h}</option>`).join("");
  });
  $("#backend").onchange = () => send({ type: "setBackend", value: $("#backend").value });

  const api = async (path, body) => {
    const r = await send({ path, body, backend: $("#backend").value });
    if (!r || r.status < 200 || r.status >= 300) {
      const d = r && r.data && r.data.detail;
      throw new Error(typeof d === "string" ? d : "Request failed. Check your inputs.");
    }
    return r.data;
  };
  const busy = async (btn, fn) => {
    const t = btn.textContent; btn.disabled = true; btn.textContent = "Working…";
    try { await fn(); } catch (e) { $("#out").innerHTML = `<div class="step"><span class="n">!</span><span class="red">${esc(e.message)}</span></div>`; }
    finally { btn.disabled = false; btn.textContent = t; }
  };

  // ---------- plain-language helpers ----------
  function legRisk(symbol, lots) {
    const m = symbol.match(/^([CP])-(BTC|ETH)-(\d+)-/);
    const size = `${lots < 0 ? "Sold" : "Bought"} ${Math.abs(lots)} × ${esc(symbol)}`;
    if (!m) {
      const und = symbol.slice(0, 3);
      return `${size}: loses if ${und} ${lots > 0 ? "falls" : "rises"}`;
    }
    const [, cp, und, strike] = m, k = "$" + (+strike).toLocaleString("en-US");
    if (lots > 0) return `${size}: can only lose what you paid for it`;
    return `${size}: loses if ${und} ${cp === "C" ? "rises above" : "falls below"} ${k}`;
  }
  const DRIVER = {
    "volatility (24h)": "how much the price swung in the last 24 hours",
    "vol vs 7-day": "today's swings compared with the past week",
    "intraday range": "today's high-to-low range",
    "24h trend": "the direction of the last 24 hours",
    "last 4h move": "the move in the last 4 hours",
    "funding rate": "the perpetual funding rate (how crowded one side is)",
    "weekend share": "how much of the night falls on a weekend",
  };
  const driverLine = d => `${DRIVER[d.name] || d.name} ${d.effect >= 0 ? "widens" : "narrows"} the range by ${Math.abs(d.effect).toFixed(2)} percentage points`;

  function stepsFor(d, status, source) {
    const budget = d.budget_usd;
    const worst = d.results.reduce((t, u) => t + u.assessment.worst_usd, 0);
    const cov = status.model ? `${pct(status.model.up.coverage)} / ${pct(status.model.down.coverage)}` : "95%";

    // 1. What we see
    let html = `<div class="step"><span class="n">1</span><h4>What Autopilot sees</h4>
      ${d.positions.map(p => `<div>${legRisk(p.symbol, p.lots)}</div>`).join("")}
      ${d.skipped.length ? `<div class="mute amber">Left out, not listed on Delta right now: ${d.skipped.map(esc).join(", ")}</div>` : ""}
      <div class="mute">${esc(source)}</div>
      <div class="mute">Budget ${inr(budget)} until ${ist(d.wake)}</div></div>`;

    // 2. What could happen
    html += `<div class="step"><span class="n">2</span><h4>What could happen by ${ist(d.wake)}</h4>
      <div class="big ${worst > budget ? "red" : "teal"}">${inr(worst)}</div>
      <div class="mute">worst plausible loss (95% of nights stay inside this)</div>` +
      d.results.map(u => {
        const p = u.prediction, a = u.assessment;
        const events = [...new Set(p.events.map(e => e.name).concat(p.forced_events))];
        return `<div>${u.underlying} could move <b>−${pct(p.down)} / +${pct(p.up)}</b> before you wake.</div>
          <details><summary>Why this range?</summary><ul>
            ${p.drivers.map(x => `<li>${esc(driverLine(x))}</li>`).join("")}
            ${events.length ? `<li class="amber">${events.map(esc).join(" and ")} is scheduled tonight: the range is widened ${p.event_multiplier.toFixed(2)}×, as much as such nights moved in the past</li>` : "<li>No Fed decision or US CPI release tonight</li>"}
            ${u.implied_move ? `<li>Cross-check: Delta's own option prices imply about ±${pct(u.implied_move)}</li>` : ""}
            <li>If the move is twice as big (1 night in 20 goes beyond the range): ${inr(a.stress_usd)}</li>
            <li>On past nights it had never seen, the real move stayed inside this range ${cov} of the time (target 95%)</li>
            ${p.unsure.length ? `<li class="red">Model unsure: ${p.unsure.map(esc).join("; ")}</li>` : ""}
          </ul></details>`;
      }).join("") + `</div>`;

    // 3 + 4. Decision, why, action
    d.results.forEach(u => {
      const a = u.assessment, h = a.hedge, r = a.resize, info = a.hedge_info;
      let what = "", why = [], act = "";
      if (a.action === "NO_ACTION") {
        what = `No protection needed tonight.`;
        why.push(`Your worst case ${inr(a.worst_usd)} is inside your ${inr(u.budget_usd)} budget, so buying protection would only cost you.`);
        why.push(`If nothing happens tonight, your positions end about ${signed(a.quiet_usd)}.`);
      } else if (a.action === "HEDGE") {
        const n = a.night_plan, recNP = a.recommend === "NIGHT_PLAN";
        what = recNP ? `Leave a Night Plan on Delta: stop orders that cost nothing unless the price moves. On a steady move the worst case drops from ${inr(a.worst_usd)} to <b class="teal">${inr(n.worst_usd)}</b>; if a stop fires and the price turns back, ${inr(n.whipsaw_usd)}.`
          : `Buy protection for ${inr(h.upfront_usd)}. Worst case drops from ${inr(a.worst_usd)} to <b class="teal">${inr(h.worst_usd)}</b>.`;
        if (a.recommend_reason) why.push(esc(a.recommend_reason));
        if (n && n.meets_budget) {
          act += `<b>Night Plan${recNP ? " (recommended)" : ""}</b><table>${n.legs.map(l => `<tr><td>${l.side === "sell" ? "Sell" : "Buy"} ${l.lots} × ${esc(l.symbol)}</td><td>if price ${l.side === "sell" ? "falls to" : "rises to"} $${(+l.stop_price).toLocaleString("en-US")}</td></tr>`).join("")}</table>
            <button class="go${recNP ? "" : " alt"}" data-plan="${n.plan_id}">Place Night Plan on Delta</button><button class="go alt" data-cancel="${n.plan_id}">Cancel plan</button>`;
          why.push(`Night Plan worst case: ${inr(n.worst_usd)} on a steady move, ${inr(n.whipsaw_usd)} if a stop fires and the price turns back, ${inr(n.gap_worst_usd)} if the price jumps 1.5% through a trigger. It waits on Delta, so it works even if Autopilot is offline.`);
        }
        if (h && h.meets_budget) {
          act += `<b style="display:block;margin-top:10px">Option hedge${recNP ? "" : " (recommended)"}</b><table>${h.legs.map(l => `<tr><td>Buy ${l.lots} × ${esc(l.symbol)}</td><td>limit $${(+l.price).toLocaleString("en-US", {maximumFractionDigits: 2})}</td></tr>`).join("")}</table>
            <button class="go${recNP ? " alt" : ""}" data-plan="${h.plan_id}">Place hedge</button>`;
        }
        if (h && h.meets_budget && info) why.push(`Checked ${info.considered.toLocaleString("en-IN")} combinations of options to buy from Delta's live order book and skipped ${info.skipped_thin} with wide spreads. This is the cheapest that keeps you under ${inr(u.budget_usd)}.`);
        if (h && h.meets_budget) {
          why.push(`The option hedge only buys options further out than the ones you sold, so the most it can cost you is what you pay for it.`);
          why.push(`If nothing happens tonight: your positions end about ${signed(a.quiet_usd)} without the option hedge and ${signed(h.quiet_book_usd)} with it.`);
          why.push(`If the move is twice as big: ${inr(a.stress_usd)} without it, ${inr(h.stress_usd)} with it.`);
        }
        if (r) why.push(`Also considered: closing ${r.close_pct}% of the position (reduce-only), worst case ${inr(r.worst_usd)}.`);
      } else if (a.action === "RESIZE" && r) {
        what = `Close ${r.close_pct}% of the position. Worst case becomes <b class="teal">${inr(r.worst_usd)}</b>.`;
        act = `<table>${r.legs.map(l => `<tr><td>${l.lots > 0 ? "Buy" : "Sell"} ${Math.abs(l.lots)} × ${esc(l.symbol)}</td><td>limit $${(+l.price).toLocaleString("en-US", {maximumFractionDigits: 2})}</td></tr>`).join("")}</table>
          <button class="go" data-plan="${r.plan_id}">Place reduce-only orders</button>`;
        why.push(`No protection with enough buyers and sellers on Delta's order book fits your budget, so the next-gentlest fix is to make the position smaller.`);
        why.push(`Reduce-only orders can only shrink what you hold, never open anything new.`);
      } else {
        what = `New entries are paused overnight.`;
        if (u.prediction.unsure.length) why.push(`The model is unsure (${u.prediction.unsure.map(esc).join("; ")}), and when unsure Autopilot does the least, not the most.`);
        else why.push(`No protection or size cut fits your budget. Consider a larger budget or closing the position yourself.`);
      }
      html += `<div class="step"><span class="n">3</span><h4>What Autopilot recommends <span class="tag ${a.action}">${a.action.replace("_", " ")}</span></h4>
        <div>${what}</div>
        <details><summary>Why this?</summary><ul>${why.map(w => `<li>${w}</li>`).join("")}</ul></details></div>`;
      if (act) html += `<div class="step"><span class="n">4</span><h4>Act: one tap, you decide</h4>${act}
        <div class="mute">Orders go to Delta's API${status.can_send ? " (testnet)" : " (dry run: signed but not sent)"}. Nothing is sent without your tap.</div></div>`;
    });
    html += `<details><summary>Full explanation (${esc(d.explanation_source)})</summary><p>${esc(d.explanation)}</p></details>`;
    return html;
  }

  async function analyse(positions, source) {
    const status = await api("/api/status"); rate = status.inr_per_usd;
    if (!status.ready) throw new Error("The model is still training. Try again in a moment.");
    const d = await api("/api/away", { positions, budget_inr: +$("#budget").value, wake: $("#wake").value, session_id: session });
    session = d.session_id;
    $("#out").innerHTML = stepsFor(d, status, source);
  }

  $("#scan").onclick = () => busy($("#scan"), async () => {
    const a = await api("/api/account");
    if (!a.connected) throw new Error(a.reason + ". Pick the server that has your API key (this laptop), or use the sample.");
    const pos = a.positions.filter(p => /^(BTCUSD|ETHUSD|[CP]-(BTC|ETH)-)/.test(p.symbol));
    if (!pos.length) throw new Error("No open BTC or ETH positions on your Delta account. Use the sample strangle to try it.");
    await analyse(pos, `Read through Delta's API from the ${a.testnet ? "testnet (demo) " : ""}account whose API key this Autopilot server holds, not from your browser login. Built into Delta, it would read your own positions directly.`);
  });

  $("#sample").onclick = () => busy($("#sample"), async () => {
    const c = await api("/api/chain/BTC");
    const opts = c.instruments.filter(i => i.kind !== "perp");
    const exp = [...new Set(opts.map(i => i.expiry))].sort().find(e => e > Date.now() / 1000 + 20 * 3600);
    const pick = (k, t) => opts.filter(i => i.expiry === exp && i.kind === k).sort((x, y) => Math.abs(x.strike - t) - Math.abs(y.strike - t))[0];
    const pos = [pick("call", c.spot * 1.02), pick("put", c.spot * 0.98)].filter(Boolean).map(i => ({ symbol: i.symbol, lots: -10 }));
    await analyse(pos, "Sample position built from Delta's live option chain: short 10 lots each of a call and a put about 2% away.");
  });

  root.addEventListener("click", e => {
    const btn = e.target;  // keep it: after the click is handled the browser resets e.target
    const cancel = btn.dataset && btn.dataset.cancel;
    if (cancel) {
      api("/api/cancel?session_id=" + encodeURIComponent(session), { plan_id: cancel })
        .then(d => btn.insertAdjacentHTML("afterend", d.results.map(r => r.ok ? `<p class="teal">Cancelled order ${r.order_id} on Delta.</p>` : `<p class="red">${esc(r.error)}</p>`).join("")))
        .catch(err => btn.insertAdjacentHTML("afterend", `<p class="red">${esc(err.message)}</p>`));
      return;
    }
    const plan = btn.dataset && btn.dataset.plan;
    if (!plan) return;
    btn.disabled = true;
    api("/api/execute?session_id=" + encodeURIComponent(session), { plan_id: plan }).then(d => {
      btn.insertAdjacentHTML("afterend", d.results.map(r => r.mode === "testnet" && r.ok
        ? `<p class="teal">✔ Testnet order ${r.order_id}: ${esc(r.sent.side)} ${r.sent.size} ${esc(r.sent.product_symbol)}${r.note ? `<br><span class="mute">${esc(r.note)}</span>` : ""}</p>`
        : r.ok ? `<p class="mute">Dry run: signed request built, nothing sent.</p><pre>${esc(JSON.stringify(r.request.body))}</pre>`
        : `<p class="red">Not sent: ${esc(r.error)}</p>`).join(""));
    }).catch(err => btn.insertAdjacentHTML("afterend", `<p class="red">${esc(err.message)}</p>`));
  });
})();
