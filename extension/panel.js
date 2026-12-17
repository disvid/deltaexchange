const sel = document.getElementById("where"), frame = document.getElementById("app");
const load = () => { frame.src = sel.value; chrome.storage.local.set({ where: sel.value }); };
chrome.storage.local.get("where", ({ where }) => { if (where) sel.value = where; load(); });
sel.onchange = load;
document.getElementById("reload").onclick = () => { frame.src = "about:blank"; setTimeout(load, 50); };
