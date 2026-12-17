// The page is https, so calls to the Autopilot backend (including http://localhost) go through here.
const HOSTS = ["http://localhost:8000", "https://delta-autopilot.onrender.com"];
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    const { backend } = await chrome.storage.local.get("backend");
    const pick = msg.backend || backend;
    const base = HOSTS.includes(pick) ? pick : HOSTS[0];
    if (msg.type === "setBackend") {
      if (HOSTS.includes(msg.value)) await chrome.storage.local.set({ backend: msg.value });
      return { ok: true };
    }
    if (msg.type === "getBackend") return { backend: base, hosts: HOSTS };
    try {
      const r = await fetch(base + msg.path, {
        method: msg.body ? "POST" : "GET",
        headers: msg.body ? { "Content-Type": "application/json" } : {},
        body: msg.body ? JSON.stringify(msg.body) : undefined });
      return { status: r.status, data: await r.json() };
    } catch (e) { return { status: 0, data: { detail: `Cannot reach ${base}. Is the app running?` } }; }
  })().then(reply);
  return true;
});
