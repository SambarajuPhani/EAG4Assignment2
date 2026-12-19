// Shared helpers used by both the background worker and the popup.

const DEFAULT_SETTINGS = { intervalMin: 5, marketHoursOnly: true };

const CONDITIONS = {
  below:    { label: "Price below ₹",        short: (t) => `< ₹${fmt(t)}` },
  above:    { label: "Price above ₹",        short: (t) => `> ₹${fmt(t)}` },
  dropPct:  { label: "Falls today by %",     short: (t) => `▼ ${t}% today` },
  risePct:  { label: "Rises today by %",     short: (t) => `▲ ${t}% today` },
  near52Low:{ label: "Within % of 52W low",  short: (t) => `≤ ${t}% from 52W low` }
};

function fmt(n) {
  if (n == null || isNaN(n)) return "—";
  return Number(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const INDEX_ALIASES = { NIFTY: "^NSEI", NIFTY50: "^NSEI", SENSEX: "^BSESN", BANKNIFTY: "^NSEBANK" };

// "reliance" -> "RELIANCE.NS"; "BSE:RELIANCE" -> "RELIANCE.BO"; "NIFTY" -> "^NSEI".
function normalizeSymbol(raw, exchange = "NS") {
  let s = String(raw || "").trim().toUpperCase().replace(/\s+/g, "");
  if (!s) return "";
  if (INDEX_ALIASES[s]) return INDEX_ALIASES[s];
  if (s.startsWith("NSE:")) return s.slice(4) + ".NS";
  if (s.startsWith("BSE:")) return s.slice(4) + ".BO";
  if (s.startsWith("^") || s.endsWith(".NS") || s.endsWith(".BO")) return s;
  return `${s}.${exchange}`;
}

async function fetchQuote(symbol) {
  const path = `/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=5m`;
  let lastErr;
  for (const host of ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"]) {
    try {
      const res = await fetch(host + path, { cache: "no-store" });
      if (res.status === 404) throw Object.assign(new Error("symbol not found"), { final: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const r = json?.chart?.result?.[0];
      if (!r) throw Object.assign(new Error("symbol not found"), { final: true });
      const m = r.meta;
      const price = m.regularMarketPrice;
      const prev = m.previousClose ?? m.chartPreviousClose;
      return {
        symbol: m.symbol,
        name: m.longName || m.shortName || m.symbol,
        price,
        prevClose: prev,
        change: price - prev,
        pct: prev ? ((price - prev) / prev) * 100 : 0,
        low52: m.fiftyTwoWeekLow,
        high52: m.fiftyTwoWeekHigh,
        time: (m.regularMarketTime || 0) * 1000
      };
    } catch (e) {
      lastErr = e;
      if (e.final) break; // no point retrying the second host for an unknown symbol
    }
  }
  throw lastErr;
}

function isConditionMet(item, q) {
  const t = Number(item.target);
  switch (item.cond) {
    case "below":     return q.price <= t;
    case "above":     return q.price >= t;
    case "dropPct":   return q.pct <= -Math.abs(t);
    case "risePct":   return q.pct >= Math.abs(t);
    case "near52Low": return q.low52 > 0 && ((q.price - q.low52) / q.low52) * 100 <= t;
    default:          return false;
  }
}

// NSE/BSE regular session: Mon–Fri, 09:15–15:30 IST (exchange holidays not included).
function isMarketOpen(now = new Date()) {
  const ist = new Date(now.getTime() + (now.getTimezoneOffset() + 330) * 60000);
  const day = ist.getDay();
  if (day === 0 || day === 6) return false;
  const mins = ist.getHours() * 60 + ist.getMinutes();
  return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30;
}
