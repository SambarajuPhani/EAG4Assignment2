# Dalal Street Price Alerts (Chrome extension)

Watch NSE / BSE stocks and get a desktop notification when a price target is hit. **v2 adds "Ask AI":** type
*"Alert me if Infosys drops 3% today and when Reliance goes below 1250"* (English or Hinglish). A Gemini Flash or local Ollama model
streams back JSON that follows a schema, every reply is validated (with one retry on failure), and the result becomes real alerts.

📊 **Benchmark results (two models, two modes): [RESULTS.md](RESULTS.md)**

## Install (2 minutes)
1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top-right).
3. Click **Load unpacked** and select this `stock-alert-extension` folder.
4. Pin the 📈 icon from the puzzle-piece menu.

## Use
- **Watchlist tab:** type a symbol (`RELIANCE`, `TCS`, `HDFCBANK`…), pick NSE or BSE (or type NIFTY / SENSEX / BANKNIFTY), a condition and a value, then **Add**.
- **✨ Ask AI tab:** describe your alerts in plain words, then click **Ask AI**:
  1. The model's reply **streams** into the dark box as it arrives.
  2. It is parsed and **validated** against the schema.
  3. If it's invalid, the validator's errors are sent back and the model **retries once** (shown in yellow).
  4. Tick the alerts you want and click **Add to watchlist**.

  Anything that isn't a price alert ("buy 10 shares", "RSI below 30") is listed under *Can't do* instead of being made up.
- **Bulk tab:** paste a list, one per line:
  ```
  RELIANCE < 1250
  TCS > 4200
  INFY -3%        # falls 3% or more today
  HDFCBANK +2%    # rises 2% or more today
  ITC 52w 5       # within 5% of its 52-week low
  BSE:SBIN < 750  # BSE listing (use the ticker name, not the numeric code)
  NIFTY -1%       # indices: NIFTY, SENSEX, BANKNIFTY
  ```
- **Alerts tab:** history of fired alerts.
- **Settings:** how often to check (1–30 min) and whether to check only during market hours (Mon–Fri 9:15–15:30 IST).

When an alert fires you get a Chrome notification, the toolbar badge shows how many alerts are currently "hit", and clicking the notification opens the stock on Google Finance. Each alert fires once and re-arms after the condition stops being true.

## Setting up the AI models (both free)
**Gemini Flash (cloud):**
1. Get a free API key at <https://aistudio.google.com/apikey>.
2. Paste it into the key box on the Ask AI tab. It is stored only in this browser's `chrome.storage.local`.
3. The default model is `gemini-3.8-flash`; you can pick another from the model box.

**Ollama (local, no key):**
1. Install Ollama and run `ollama pull qwen2.5:7b`.
2. Choose *Ollama (local)* on the Ask AI tab.

Ollama normally rejects requests from browser extensions (HTTP 403). The extension adds one network rule that removes the `Origin` header **only from its own requests to `localhost:11434`**, so websites still can't reach your Ollama. If you still see a 403, set this once in PowerShell and restart Ollama:

```powershell
[Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", "chrome-extension://*", "User")
```

## How the AI part works
```
request ──► system prompt + JSON Schema ──► Gemini (SSE) / Ollama (NDJSON) stream ──► tokens shown live
                                                                                          │
                       ┌───────────── JSON.parse + schema check + business rules ◄────────┘
                       │ valid ──► alert cards ──► watchlist (re-checked against Yahoo Finance)
                       └ invalid ──► send the errors back to the model, retry once ──► valid / give up
```
- **Schema** (`ALERT_SCHEMA` in [llm.js](llm.js)): `{ alerts: [{ symbol, exchange: NSE|BSE, condition: below|above|dropPct|risePct|near52Low, value }], unsupported: [string], summary }` with `additionalProperties: false`.
- **Validator:** a small JSON Schema checker (types, required fields, enums, no extra fields, max items) plus business rules: the symbol is a bare NSE ticker in capitals, the value is positive, and percents are at most 100.
- **Two output modes** (checkbox on the Ask AI tab):
  - *native:* the provider enforces the schema (Gemini `responseJsonSchema`, Ollama `format`).
  - *prompt:* the schema is only described in the prompt, so validation and retry do the work.
- **Context:** prices of stocks already on your watchlist go into the prompt, so *"10% below the current price"* works.

## Files
| File | Role |
|---|---|
| `manifest.json` | Manifest V3: storage, alarms, notifications, header rule; hosts for Yahoo Finance, Gemini and local Ollama |
| `background.js` | Service worker: the `chrome.alarms` timer fetches quotes, evaluates rules, fires notifications, sets the badge, and installs the Ollama header rule |
| `common.js` | Symbol normalisation, Yahoo quote fetch, rule evaluation, IST market hours |
| `llm.js` | **Prompt, schema, validator, Gemini and Ollama streaming, retry-once loop.** Shared by the popup and the benchmark |
| `popup.html/.css/.js` | Watchlist, Bulk, Alerts, Settings tabs |
| `popup-ai.js` | Ask AI tab: live stream view, retry display, result cards |
| `bench/` | Baseline task set (`tasks.json`), runner (`run.js`), price table, and `report.js`, which writes [RESULTS.md](RESULTS.md) |

## Benchmark
```powershell
node bench/run.js --provider ollama --model qwen2.5:7b --mode native
node bench/run.js --provider gemini --model gemini-3.8-flash --mode native   # needs $env:GEMINI_API_KEY
node bench/report.js                                                          # rebuilds RESULTS.md
```
Prices come from Yahoo Finance's public chart endpoint, with no key needed. Exchange holidays are not built in. This is a reminder tool, not investment advice.
