const $ = (id) => document.getElementById(id);
const store = chrome.storage.local;

// ---------- tabs ----------
document.querySelectorAll(".tab").forEach((t) =>
  t.addEventListener("click", () => {
    document.querySelectorAll(".tab, .panel").forEach((el) => el.classList.remove("active"));
    t.classList.add("active");
    $(t.dataset.tab).classList.add("active");
  })
);

for (const [key, c] of Object.entries(CONDITIONS)) $("cond").add(new Option(c.label, key));

// ---------- rendering ----------
async function render() {
  const { watchlist = [], log = [], lastRun } = await store.get(["watchlist", "log", "lastRun"]);
  $("market").textContent = isMarketOpen() ? "🟢 Market open" : "⚪ Market closed";
  $("lastRun").textContent = lastRun ? `checked ${new Date(lastRun).toLocaleTimeString("en-IN")}` : "never checked";

  $("count").textContent = `${watchlist.length} alert${watchlist.length === 1 ? "" : "s"}`;
  $("empty").style.display = watchlist.length ? "none" : "block";
  const list = $("list");
  list.innerHTML = "";
  // Triggered alerts first.
  [...watchlist].sort((a, b) => (b.triggered | 0) - (a.triggered | 0)).forEach((w) => {
    const li = document.createElement("li");
    li.className = "stock" + (w.triggered ? " hit" : "") + (w.error ? " err" : "");
    const dir = (w.pct ?? 0) >= 0 ? "up" : "down";
    const ticker = w.symbol.replace(/\.(NS|BO)$/, "");
    const exch = w.symbol.endsWith(".BO") ? "BSE" : w.symbol.endsWith(".NS") ? "NSE" : "";
    li.innerHTML = `
      <div><span class="sym"></span> <span class="chip"></span></div>
      <div class="price">${w.price != null ? "₹" + fmt(w.price) : "…"}</div>
      <button class="del" title="Remove">×</button>
      <div class="name"></div>
      <div class="chg ${dir}">${w.pct != null ? `${w.change >= 0 ? "+" : ""}${fmt(w.change)} (${w.pct.toFixed(2)}%)` : ""}</div>
      <div class="rule"><span class="chip ${w.triggered ? "hit" : ""}"></span></div>`;
    li.querySelector(".sym").textContent = ticker;
    li.querySelector(".chip").textContent = exch;
    li.querySelector(".name").textContent = w.error ? `⚠ ${w.error}` : (w.name || "");
    li.querySelector(".rule .chip").textContent =
      (w.triggered ? "🔔 HIT · " : "Alert when ") + CONDITIONS[w.cond].short(w.target);
    li.querySelector(".del").addEventListener("click", () => removeItem(w.id));
    list.appendChild(li);
  });

  $("logEmpty").style.display = log.length ? "none" : "block";
  $("logList").innerHTML = "";
  log.forEach((l) => {
    const li = document.createElement("li");
    li.className = "log";
    li.innerHTML = `<time></time><span></span>`;
    li.querySelector("time").textContent = new Date(l.at).toLocaleString("en-IN");
    li.querySelector("span").textContent = l.text;
    $("logList").appendChild(li);
  });
}

// ---------- add / remove ----------
async function addItems(items) {
  const { watchlist = [] } = await store.get("watchlist");
  const added = [], failed = [];
  await Promise.all(items.map(async (it) => {
    try {
      const q = await fetchQuote(it.symbol); // validates the symbol
      added.push({
        id: crypto.randomUUID(), symbol: q.symbol, name: q.name, cond: it.cond, target: Number(it.target),
        price: q.price, change: q.change, pct: q.pct, low52: q.low52, triggered: false, createdAt: Date.now()
      });
    } catch (e) {
      failed.push(`${it.symbol} (${e.message})`);
    }
  }));
  await store.set({ watchlist: [...watchlist, ...added] });
  if (added.length) await chrome.runtime.sendMessage({ type: "checkNow" });
  return { added, failed };
}

async function removeItem(id) {
  const { watchlist = [] } = await store.get("watchlist");
  await store.set({ watchlist: watchlist.filter((w) => w.id !== id) });
  await chrome.runtime.sendMessage({ type: "badge" });
  render();
}

function setMsg(el, text, ok) { el.textContent = text; el.className = "msg " + (ok ? "ok" : "err"); }

$("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const symbol = normalizeSymbol($("symbol").value, $("exchange").value);
  const target = $("target").value;
  if (!symbol || target === "") return;
  $("addBtn").disabled = true;
  setMsg($("formMsg"), "Looking up " + symbol + "…", true);
  const { added, failed } = await addItems([{ symbol, cond: $("cond").value, target }]);
  $("addBtn").disabled = false;
  if (added.length) {
    setMsg($("formMsg"), `Added ${added[0].name}`, true);
    $("symbol").value = ""; $("target").value = "";
  } else setMsg($("formMsg"), "Couldn't find " + failed.join(", ") + ". Check the NSE/BSE symbol.", false);
  render();
});

// Prefill a sensible target when the user picks a condition.
$("cond").addEventListener("change", () => {
  $("target").placeholder = $("cond").value === "below" || $("cond").value === "above" ? "Price ₹" : "Percent %";
});

// ---------- bulk add ----------
// Accepts: "RELIANCE < 1250", "TCS > 4200", "INFY -3%", "HDFCBANK +2%", "ITC 52w 5", "BSE:500325 < 1200"
function parseLine(line) {
  const s = line.trim();
  if (!s) return null;
  let m;
  if ((m = s.match(/^(\S+)\s*(<=?|below)\s*₹?\s*([\d.]+)$/i)))  return { symbol: m[1], cond: "below", target: m[3] };
  if ((m = s.match(/^(\S+)\s*(>=?|above)\s*₹?\s*([\d.]+)$/i)))  return { symbol: m[1], cond: "above", target: m[3] };
  if ((m = s.match(/^(\S+)\s+-\s*([\d.]+)\s*%$/)))             return { symbol: m[1], cond: "dropPct", target: m[2] };
  if ((m = s.match(/^(\S+)\s+\+\s*([\d.]+)\s*%$/)))            return { symbol: m[1], cond: "risePct", target: m[2] };
  if ((m = s.match(/^(\S+)\s+52w\s*([\d.]+)\s*%?$/i)))         return { symbol: m[1], cond: "near52Low", target: m[2] };
  return { error: s };
}

$("bulkAdd").addEventListener("click", async () => {
  const parsed = $("bulkText").value.split(/[\n,;]+/).map(parseLine).filter(Boolean);
  const bad = parsed.filter((p) => p.error).map((p) => p.error);
  const good = parsed.filter((p) => !p.error).map((p) => ({ ...p, symbol: normalizeSymbol(p.symbol) }));
  if (!good.length) return setMsg($("bulkMsg"), bad.length ? `Couldn't read: ${bad.join(" | ")}` : "Nothing to add.", false);
  $("bulkAdd").disabled = true;
  setMsg($("bulkMsg"), `Looking up ${good.length} stocks…`, true);
  const { added, failed } = await addItems(good);
  $("bulkAdd").disabled = false;
  const problems = [...bad.map((b) => `couldn't read "${b}"`), ...failed.map((f) => `not found: ${f}`)];
  setMsg($("bulkMsg"), `Added ${added.length}.` + (problems.length ? " " + problems.join("; ") : ""), !problems.length);
  if (added.length && !problems.length) $("bulkText").value = "";
  render();
});

// ---------- actions ----------
$("checkNow").addEventListener("click", async () => {
  $("checkNow").disabled = true;
  $("checkNow").textContent = "Checking…";
  const r = await chrome.runtime.sendMessage({ type: "checkNow" });
  $("checkNow").disabled = false;
  $("checkNow").textContent = r?.fired ? `🔔 ${r.fired} alert(s) fired` : "⟳ Check now";
  setTimeout(() => ($("checkNow").textContent = "⟳ Check now"), 3000);
  render();
});

$("clearLog").addEventListener("click", async () => { await store.set({ log: [] }); render(); });

// ---------- settings ----------
(async () => {
  const { settings = {} } = await store.get("settings");
  const s = { ...DEFAULT_SETTINGS, ...settings };
  $("interval").value = String(s.intervalMin);
  $("marketOnly").checked = s.marketHoursOnly;
})();

async function saveSettings() {
  await store.set({ settings: { intervalMin: Number($("interval").value), marketHoursOnly: $("marketOnly").checked } });
  await chrome.runtime.sendMessage({ type: "reschedule" });
}
$("interval").addEventListener("change", saveSettings);
$("marketOnly").addEventListener("change", saveSettings);

$("testNotif").addEventListener("click", () =>
  chrome.notifications.create({
    type: "basic", iconUrl: "icons/icon128.png",
    title: "🔔 Test alert", message: "Notifications are working. You'll see alerts like this when a target is hit."
  })
);

// Live-refresh the list whenever the background worker writes new prices.
chrome.storage.onChanged.addListener(render);
render();
