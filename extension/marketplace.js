// Subscribe Guard on Delta's Algo Marketplace: a verdict badge on every strategy card, with the reasons one click away.
(() => {
  if (window.__subscribeGuard) return;
  window.__subscribeGuard = true;
  const send = m => new Promise(r => chrome.runtime.sendMessage(m, r));
  const esc = s => String(s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
  const LABEL = {OK: "Subscribe", STAGGER: "Join in parts", WAIT: "Wait", AVOID: "Avoid for now"};
  const COLOR = {OK: "#1f9e6e", STAGGER: "#c48a10", WAIT: "#5d6473", AVOID: "#d93a50"};
  const pct = v => v === null || v === undefined ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1) + "%";
  let report = null, loading = false;

  // One popover in a shadow root, so Delta's styles and ours never mix.
  const host = document.createElement("div");
  host.id = "subscribe-guard-root";
  document.documentElement.appendChild(host);
  const root = host.attachShadow({mode: "open"});
  root.innerHTML = `<style>:host{--panel:#16181f;--panel2:#1c1f27;--line:#2a2e39;--ink:#e8eaee;--mute:#8b92a1;--accent:#7c5cff;--green:#2ebd85;--red:#f6465d}
    :host(.light){--panel:#fff;--panel2:#f0f1f4;--line:#e1e3e8;--ink:#14161c;--mute:#656c7a;--accent:#5b3fe0;--green:#0e9f6e;--red:#e0253f}
    
    *{box-sizing:border-box;font-family:Inter,"Segoe UI",system-ui,sans-serif;font-variant-numeric:tabular-nums}
    .pop{position:fixed;z-index:2147483647;width:380px;max-width:calc(100vw - 24px);max-height:75vh;overflow:auto;background:var(--panel);color:var(--ink);
      border:1px solid var(--line);border-radius:12px;box-shadow:0 8px 30px #0007;padding:14px;font-size:13px;display:none}
    .pop.open{display:block}
    .tag{display:inline-block;padding:2px 9px;border-radius:6px;color:#fff;font-weight:700;font-size:11px}
    h3{margin:6px 0 8px;font-size:15px;font-weight:600}
    ol{margin:6px 0;padding-left:18px}li{margin:4px 0;line-height:1.4}
    .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.mute{color:var(--mute);font-size:11px}
    .stats{display:flex;gap:6px;margin:8px 0}.stat{flex:1;border:1px solid var(--line);border-radius:4px;padding:6px 8px;background:var(--panel2)}
    .stat small{display:block;color:var(--mute);font-size:11px}.stat b{font-size:15px;font-weight:600}
    button{border:0;border-radius:8px;padding:8px 10px;font-weight:600;cursor:pointer;font-size:12px}
    .go{background:var(--accent);color:#fff;width:100%;margin-top:8px}.x{background:none;margin-left:auto;font-size:16px;color:var(--mute)}
    .red{color:var(--red)}.teal{color:var(--green)}
  </style><div class="pop" id="pop"></div>`;
  const pop = root.getElementById("pop");
  document.addEventListener("click", e => { if (!e.composedPath().includes(host) && !e.target.closest?.(".sg-badge")) pop.classList.remove("open"); });

  function syncTheme() {
    const m = (getComputedStyle(document.body).backgroundColor || "").match(/\d+/g);
    host.classList.toggle("light", !!m && m.length >= 3 && (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) > 150);
  }
  function show(r, anchor) {
    syncTheme();
    const b = anchor.getBoundingClientRect();
    pop.style.left = Math.min(b.left, innerWidth - 395) + "px";
    pop.style.top = (b.bottom + 6 + 360 > innerHeight ? Math.max(8, b.top - 366) : b.bottom + 6) + "px";
    const size = r.max_amount_inr && (r.verdict === "OK" || r.verdict === "STAGGER");
    pop.innerHTML = `<div class="row"><span class="tag" style="background:${COLOR[r.verdict]}">${LABEL[r.verdict]}</span>
        <b>Subscribe Guard</b><button class="x" id="close">×</button></div>
      <h3>${esc(r.headline)}</h3>
      <div class="stats">
        <div class="stat"><small>Live since launch</small><b>${pct(r.live_pct)}</b></div>
        <div class="stat"><small>Backtest</small><b>${r.backtest_annual_pct === null ? "–" : Math.round(r.backtest_annual_pct) + "%/yr"}</b></div>
        <div class="stat"><small>Subscribers</small><b class="${(r.subscriber_pnl_usd || 0) < 0 ? "red" : "teal"}">${(r.subscriber_pnl_usd || 0) < 0 ? "−" : "+"}$${Math.abs(Math.round(r.subscriber_pnl_usd || 0)).toLocaleString("en-IN")}</b></div>
      </div>
      <b>Why</b><ol>${r.reasons.map(x => `<li>${esc(x)}</li>`).join("")}</ol>
      ${size ? `<button class="go" id="watch">I'm joining with ₹${r.max_amount_inr.toLocaleString("en-IN")}: watch it for me</button>` : ""}
      <p class="mute">From this strategy's own live trades on Delta. Budget ₹${report.budget_inr.toLocaleString("en-IN")} for a bad month; change it in the Autopilot app.</p>`;
    pop.classList.add("open");
    root.getElementById("close").onclick = () => pop.classList.remove("open");
    const w = root.getElementById("watch");
    if (w) w.onclick = async () => {
      w.disabled = true; w.textContent = "Saving…";
      const res = await send({path: "/api/watch", body: {strategy_id: r.id, amount_inr: r.max_amount_inr, budget_inr: report.budget_inr,
        plan: r.verdict === "STAGGER" ? "parts" : "now"}});
      w.textContent = res.status === 200 ? "Watching. It will show in your Morning Brief." : "Could not save: " + (res.data.detail || res.status);
    };
  }

  function badge(r) {
    const b = document.createElement("button");
    b.className = "sg-badge";
    b.type = "button";
    b.textContent = "🛡 " + LABEL[r.verdict];
    b.title = r.headline;
    b.style.cssText = `all:unset;cursor:pointer;display:inline-block;margin:6px 0 2px;padding:3px 10px;border-radius:99px;font:600 12px system-ui,sans-serif;color:#fff;background:${COLOR[r.verdict]}`;
    b.onclick = e => { e.preventDefault(); e.stopPropagation(); show(r, b); };
    return b;
  }

  function decorate() {
    if (!report) return;
    const leaves = [...document.querySelectorAll("main div, main span, main p, main h1, main h2, main h3")].filter(e => e.childElementCount === 0);
    for (const r of report.rows) {
      for (const el of leaves) {
        if (el.textContent.trim() !== r.name || el.dataset.sg) continue;
        el.dataset.sg = "1";
        el.parentElement?.appendChild(badge(r));
      }
    }
  }

  async function load() {
    if (report || loading) return;
    loading = true;
    const res = await send({path: "/api/subscribe_smart?budget=10000"});
    loading = false;
    if (res && res.status === 200) { report = res.data; decorate(); }
  }

  // Delta is a single-page app: keep checking as cards render or the route changes.
  const onMarketplace = () => location.pathname.includes("algo_marketplace");
  let pending = false;
  new MutationObserver(() => {
    if (!onMarketplace() || pending) return;
    pending = true;
    setTimeout(() => { pending = false; report ? decorate() : load(); }, 400);
  }).observe(document.documentElement, {childList: true, subtree: true});
  if (onMarketplace()) load();
})();
