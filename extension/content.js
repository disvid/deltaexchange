// Floating Autopilot widget on Delta Exchange. Lives in a shadow root so Delta's styles cannot clash.
(() => {
  if (document.getElementById("delta-autopilot-root")) return;
  const host = document.createElement("div");
  host.id = "delta-autopilot-root";
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
  <style>:host{--panel:#16181f;--panel2:#1c1f27;--line:#2a2e39;--line2:#383d4b;--ink:#e8eaee;--mute:#8b92a1;--bg:#0b0c10;--accent:#7c5cff;--green:#2ebd85;--red:#f6465d;--amber:#f0b429}
    :host(.light){--panel:#fff;--panel2:#f0f1f4;--line:#e1e3e8;--line2:#cfd2d9;--ink:#14161c;--mute:#656c7a;--bg:#f4f5f7;--accent:#5b3fe0;--green:#0e9f6e;--red:#e0253f;--amber:#b7791f}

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
  </style>
  <button class="fab" id="fab"><svg viewBox="0 0 26 26"><path d="M3 21 13 3l10 18z" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/><path d="M8.5 16.5h9" stroke="#2ebd85" stroke-width="2.4" stroke-linecap="round"/></svg>Autopilot</button>
  <div class="panel" id="panel">
    <h3>Autopilot</h3><p class="sub">Overnight risk guard for F&amp;O</p>
    <label>Backend</label><select id="backend"></select>
    <label>Most I can lose by morning (₹)</label><input id="budget" type="number" value="2000" min="1">
    <label>Away until (IST)</label><input id="wake" type="time" value="08:00">
    <button class="go" id="scan">Scan my Delta positions</button>
    <button class="go alt" id="sample">No positions? Use a sample short strangle</button>
    <div id="out"></div>
  </div>`;
  const $ = s => root.querySelector(s);
  const send = m => new Promise(r => chrome.runtime.sendMessage(m, r));
  const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const inr = (usd, rate) => (usd < 0 ? "−" : "") + "₹" + Math.abs(Math.round(usd * rate)).toLocaleString("en-IN");
  let session = "", rate = 85;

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
    try { await fn(); } catch (e) { $("#out").innerHTML = `<div class="box red">${esc(e.message)}</div>`; }
    finally { btn.disabled = false; btn.textContent = t; }
  };

  async function analyse(positions, note) {
    const s = await api("/api/status"); rate = s.inr_per_usd;
    if (!s.ready) throw new Error("The model is still training. Try again in a moment.");
    const d = await api("/api/away", { positions, budget_inr: +$("#budget").value, wake: $("#wake").value, session_id: session });
    session = d.session_id;
    const worst = d.results.reduce((t, u) => t + u.assessment.worst_usd, 0);
    $("#out").innerHTML = `<div class="mute">${esc(note)}</div>
      <div class="big ${worst > d.budget_usd ? "red" : "teal"}">${inr(worst, rate)}</div>
      <div class="mute">worst plausible loss by morning · budget ${inr(d.budget_usd, rate)}</div>
      <p>${esc(d.explanation)}</p>` + d.results.map(u => {
        const a = u.assessment, h = a.hedge, r = a.resize;
        const opt = (a.action === "HEDGE" && h) ? `<div class="box"><b>Hedge for ${inr(h.upfront_usd, rate)}, cap at ${inr(h.worst_usd, rate)}</b>
            <table>${h.legs.map(l => `<tr><td>Buy ${l.lots} × ${esc(l.symbol)}</td><td>$${l.price}</td></tr>`).join("")}</table>
            <button class="go" data-plan="${h.plan_id}">Place hedge</button></div>`
          : (a.action === "RESIZE" && r) ? `<div class="box"><b>Close ${r.close_pct}% (reduce-only)</b>
            <button class="go" data-plan="${r.plan_id}">Place reduce-only orders</button></div>` : "";
        return `<div class="box"><span class="tag ${a.action}">${a.action.replace("_", " ")}</span> <b>${u.underlying}</b>
          <div class="mute">Model range −${(u.prediction.down * 100).toFixed(1)}% / +${(u.prediction.up * 100).toFixed(1)}% (95%)</div></div>${opt}`;
      }).join("");
  }

  $("#scan").onclick = () => busy($("#scan"), async () => {
    const a = await api("/api/account");
    if (!a.connected) throw new Error(a.reason + ". Pick the backend that has your API key (this laptop), or use the sample.");
    const pos = a.positions.filter(p => /^(BTCUSD|ETHUSD|[CP]-(BTC|ETH)-)/.test(p.symbol));
    if (!pos.length) throw new Error("No open BTC or ETH positions on your Delta account. Use the sample strangle to try it.");
    await analyse(pos, `${pos.length} open position(s) read from your Delta account`);
  });

  $("#sample").onclick = () => busy($("#sample"), async () => {
    const c = await api("/api/chain/BTC");
    const opts = c.instruments.filter(i => i.kind !== "perp");
    const exp = [...new Set(opts.map(i => i.expiry))].sort().find(e => e > Date.now() / 1000 + 20 * 3600);
    const pick = (k, t) => opts.filter(i => i.expiry === exp && i.kind === k).sort((x, y) => Math.abs(x.strike - t) - Math.abs(y.strike - t))[0];
    const pos = [pick("call", c.spot * 1.02), pick("put", c.spot * 0.98)].filter(Boolean).map(i => ({ symbol: i.symbol, lots: -10 }));
    await analyse(pos, "Sample: short 10 lots each of a call and a put, about 2% out");
  });

  root.addEventListener("click", e => {
    const btn = e.target;  // keep it: after the click is handled the browser resets e.target
    const plan = btn.dataset && btn.dataset.plan;
    if (!plan) return;
    btn.disabled = true;
    api("/api/execute?session_id=" + encodeURIComponent(session), { plan_id: plan }).then(d => {
      btn.insertAdjacentHTML("afterend", d.results.map(r => r.mode === "testnet" && r.ok
        ? `<p class="teal">✔ Testnet order ${r.order_id}: ${esc(r.sent.side)} ${r.sent.size} ${esc(r.sent.product_symbol)}</p>`
        : r.ok ? `<p class="mute">Dry run: signed request built, nothing sent.</p><pre>${esc(JSON.stringify(r.request.body))}</pre>`
        : `<p class="red">Refused: ${esc(r.error)}</p>`).join(""));
    }).catch(err => btn.insertAdjacentHTML("afterend", `<p class="red">${esc(err.message)}</p>`));
  });
})();
