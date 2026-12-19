importScripts("common.js");

const ALARM = "poll-prices";

async function getState() {
  const { watchlist = [], settings = {}, log = [] } =
    await chrome.storage.local.get(["watchlist", "settings", "log"]);
  return { watchlist, settings: { ...DEFAULT_SETTINGS, ...settings }, log };
}

async function schedule() {
  const { settings } = await getState();
  await chrome.alarms.clear(ALARM);
  chrome.alarms.create(ALARM, { delayInMinutes: 0.1, periodInMinutes: Number(settings.intervalMin) || 5 });
}

async function updateBadge(watchlist) {
  const hits = watchlist.filter((w) => w.triggered).length;
  await chrome.action.setBadgeText({ text: hits ? String(hits) : "" });
  await chrome.action.setBadgeBackgroundColor({ color: "#d93025" });
}

// Checks every stock once. `force` ignores the market-hours setting (used by "Check now").
async function checkAll(force = false) {
  const { watchlist, settings, log } = await getState();
  if (!watchlist.length) return { checked: 0, fired: 0 };
  if (!force && settings.marketHoursOnly && !isMarketOpen()) return { checked: 0, fired: 0, skipped: "market closed" };

  let fired = 0;
  // Fetch all quotes in parallel, one request per unique symbol.
  const symbols = [...new Set(watchlist.map((w) => w.symbol))];
  const quotes = {};
  await Promise.all(symbols.map(async (s) => {
    try { quotes[s] = await fetchQuote(s); } catch (e) { quotes[s] = { error: e.message }; }
  }));

  for (const item of watchlist) {
    const q = quotes[item.symbol];
    item.checkedAt = Date.now();
    if (!q || q.error) { item.error = q?.error || "fetch failed"; continue; }
    item.error = null;
    Object.assign(item, { name: q.name, price: q.price, change: q.change, pct: q.pct, low52: q.low52, high52: q.high52 });

    const met = isConditionMet(item, q);
    if (met && !item.triggered) {
      // Fire once; re-arm only after the condition clears, so you aren't spammed every poll.
      item.triggered = true;
      item.triggeredAt = Date.now();
      fired++;
      const ticker = item.symbol.replace(/\.(NS|BO)$/, "");
      const msg = `${ticker} is at ₹${fmt(q.price)} (${q.pct >= 0 ? "+" : ""}${q.pct.toFixed(2)}% today). Your alert: ${CONDITIONS[item.cond].short(item.target)}`;
      chrome.notifications.create(`alert|${item.symbol}|${Date.now()}`, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: `🔔 ${ticker} alert hit`,
        message: msg,
        priority: 2,
        requireInteraction: true
      });
      log.unshift({ at: Date.now(), symbol: item.symbol, text: msg });
    } else if (!met && item.triggered) {
      item.triggered = false;
    }
  }

  await chrome.storage.local.set({ watchlist, log: log.slice(0, 30), lastRun: Date.now() });
  await updateBadge(watchlist);
  return { checked: symbols.length, fired };
}

// Ollama rejects requests whose Origin is chrome-extension://… (HTTP 403) unless OLLAMA_ORIGINS is set.
// Strip the Origin header, but only on this extension's own requests to the local Ollama port,
// so web pages you visit still can't talk to your Ollama.
async function allowLocalOllama() {
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: { type: "modifyHeaders", requestHeaders: [{ header: "origin", operation: "remove" }] },
      condition: {
        urlFilter: "|http://localhost:11434/",
        initiatorDomains: [chrome.runtime.id],
        resourceTypes: ["xmlhttprequest", "other"]
      }
    }]
  });
}

chrome.runtime.onInstalled.addListener(allowLocalOllama);
chrome.runtime.onStartup.addListener(allowLocalOllama);
chrome.runtime.onInstalled.addListener(schedule);
chrome.runtime.onStartup.addListener(schedule);
chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARM) checkAll(false); });

chrome.notifications.onClicked.addListener((id) => {
  const symbol = id.split("|")[1];
  if (symbol) chrome.tabs.create({ url: `https://www.google.com/finance/quote/${symbol.replace(/\.NS$/, ":NSE").replace(/\.BO$/, ":BOM")}` });
  chrome.notifications.clear(id);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "checkNow") { checkAll(true).then(sendResponse); return true; }
  if (msg.type === "reschedule") { schedule().then(() => sendResponse({ ok: true })); return true; }
  if (msg.type === "badge") { getState().then((s) => updateBadge(s.watchlist)).then(() => sendResponse({ ok: true })); return true; }
});
