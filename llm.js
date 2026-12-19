// LLM layer: turns a plain-English request into validated alert JSON.
// The extension popup (classic <script>) and the Node benchmark (require) both load this exact file,
// so the benchmark measures the same prompt, schema, validator and retry logic that ships.
(function (root) {
  "use strict";

  const INDICES = new Set(["NIFTY", "BANKNIFTY", "SENSEX"]);
  const CONDITIONS = ["below", "above", "dropPct", "risePct", "near52Low"];

  // ---------- 1. The schema every reply must follow ----------
  const ALERT_SCHEMA = {
    type: "object",
    properties: {
      alerts: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          properties: {
            symbol: { type: "string", description: "NSE trading symbol in capitals, or NIFTY / BANKNIFTY / SENSEX" },
            exchange: { type: "string", enum: ["NSE", "BSE"] },
            condition: { type: "string", enum: CONDITIONS },
            value: { type: "number", description: "Rupees for below/above, percent (3 means 3%) otherwise" }
          },
          required: ["symbol", "exchange", "condition", "value"],
          additionalProperties: false
        }
      },
      unsupported: { type: "array", items: { type: "string" }, description: "Parts of the request that cannot be expressed as an alert" },
      summary: { type: "string", description: "One short sentence describing the alerts" }
    },
    required: ["alerts", "unsupported", "summary"],
    additionalProperties: false
  };

  function buildSystemPrompt(prices) {
    const priceLines = prices && Object.keys(prices).length
      ? Object.entries(prices).map(([s, p]) => `${s} ₹${p}`).join(", ")
      : "none provided";
    return [
      "You convert a user's request about Indian stock market price alerts into JSON.",
      "Reply with ONLY one JSON object: no markdown, no code fences, no text before or after it.",
      "It must follow this JSON Schema exactly:",
      JSON.stringify(ALERT_SCHEMA),
      "",
      "Rules:",
      "- symbol: the official NSE trading symbol in capitals. Examples: Tata Consultancy Services -> TCS, Mahindra & Mahindra -> M&M, Bajaj Finance -> BAJFINANCE, Hindalco -> HINDALCO. Indices: NIFTY (Nifty 50), BANKNIFTY (Bank Nifty), SENSEX.",
      "- exchange: \"BSE\" only if the user mentions BSE (and for SENSEX); otherwise \"NSE\".",
      "- condition: below = price at or under value rupees; above = price at or over value rupees; dropPct = falls by value % or more today; risePct = rises by value % or more today; near52Low = within value % of its 52-week low.",
      "- value: a positive number. Write numbers in words as digits (\"two thousand\" -> 2000). Percent as a plain number (3% -> 3).",
      "- \"X% below/above the current price\": compute the rupee value from CURRENT PRICES below, rounded to 2 decimals, and use below/above.",
      "- \"moves X% either way\" means two alerts: dropPct X and risePct X.",
      "- Anything that is not a price alert (buy/sell orders, RSI, volume, news, unknown companies) goes in \"unsupported\" as a short phrase. Never invent an alert for it.",
      "- Use empty arrays when there is nothing to put in them.",
      "- The user may write in English or Hinglish.",
      "",
      `CURRENT PRICES: ${priceLines}`
    ].join("\n");
  }

  // ---------- 2. Validation: JSON Schema subset + business rules ----------
  function checkSchema(value, schema, path, errors) {
    const t = schema.type;
    const actual = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
    if (t && actual !== t) { errors.push(`${path}: expected ${t}, got ${actual}`); return; }
    if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: "${value}" is not one of ${schema.enum.join(", ")}`);
    if (t === "object") {
      for (const k of schema.required || []) if (!(k in value)) errors.push(`${path}: missing required field "${k}"`);
      for (const k of Object.keys(value)) {
        if (schema.properties && schema.properties[k]) checkSchema(value[k], schema.properties[k], `${path}.${k}`, errors);
        else if (schema.additionalProperties === false) errors.push(`${path}: unexpected field "${k}"`);
      }
    }
    if (t === "array") {
      if (schema.maxItems != null && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`);
      value.forEach((v, i) => checkSchema(v, schema.items, `${path}[${i}]`, errors));
    }
    if (t === "number" && !Number.isFinite(value)) errors.push(`${path}: not a finite number`);
  }

  function businessRules(data, errors) {
    (data.alerts || []).forEach((a, i) => {
      const p = `$.alerts[${i}]`;
      if (typeof a.symbol === "string" && !/^[A-Z0-9&-]{1,20}$/.test(a.symbol))
        errors.push(`${p}.symbol: "${a.symbol}" must be an NSE symbol in capitals with no spaces or suffix (e.g. RELIANCE, not "Reliance Industries" or RELIANCE.NS)`);
      if (typeof a.value === "number" && a.value <= 0) errors.push(`${p}.value: must be greater than 0`);
      if (["dropPct", "risePct", "near52Low"].includes(a.condition) && a.value > 100)
        errors.push(`${p}.value: ${a.value} is a percent for ${a.condition} and must be 100 or less`);
    });
    if (typeof data.summary === "string" && !data.summary.trim()) errors.push("$.summary: must not be empty");
  }

  // Returns { parsed, data, errors }. parsed=false means the text was not JSON at all.
  function parseAndValidate(text) {
    let data;
    try { data = JSON.parse(String(text).trim()); }
    catch (e) { return { parsed: false, data: null, errors: [`Reply is not valid JSON (${e.message}). Return only the JSON object, without markdown fences or extra text.`] }; }
    const errors = [];
    checkSchema(data, ALERT_SCHEMA, "$", errors);
    if (!errors.length) businessRules(data, errors);
    return { parsed: true, data: errors.length ? null : data, errors };
  }

  function retryMessage(errors) {
    return "Your previous reply was rejected by the validator:\n- " + errors.join("\n- ") +
      "\nReturn ONLY the corrected JSON object that follows the schema.";
  }

  // ---------- 3. Streaming transports ----------
  async function readLines(body, onLine) {
    const reader = body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) onLine(line);
      }
    }
    if (buf.trim()) onLine(buf.trim());
  }

  function httpError(provider, status, detail) {
    const e = new Error(`${provider} HTTP ${status}: ${detail}`);
    e.status = status;
    return e;
  }

  // Gemini: server-sent events from :streamGenerateContent?alt=sse
  async function streamGemini({ model, apiKey, system, messages, native, onToken, signal }) {
    if (!apiKey) throw new Error("Gemini needs an API key (free from aistudio.google.com/apikey).");
    const generationConfig = {};
    if (native) { generationConfig.responseMimeType = "application/json"; generationConfig.responseJsonSchema = ALERT_SCHEMA; }
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
      generationConfig
    };
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal
    });
    if (!res.ok) {
      let detail = await res.text();
      try { detail = JSON.parse(detail).error.message; } catch (_) {}
      throw httpError("Gemini", res.status, String(detail).slice(0, 300));
    }
    let text = "";
    const usage = { inTok: 0, outTok: 0 };
    await readLines(res.body, (line) => {
      if (!line.startsWith("data:")) return;
      const j = JSON.parse(line.slice(5));
      for (const part of j.candidates?.[0]?.content?.parts || []) {
        if (part.text && !part.thought) { text += part.text; onToken(part.text); }
      }
      const u = j.usageMetadata;
      if (u) { usage.inTok = u.promptTokenCount || 0; usage.outTok = (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0); }
    });
    return { text, usage };
  }

  // Ollama: newline-delimited JSON from /api/chat
  async function streamOllama({ model, baseUrl, system, messages, native, onToken, signal }) {
    const body = {
      model,
      stream: true,
      messages: [{ role: "system", content: system }, ...messages],
      options: { temperature: 0 },
      keep_alive: "15m"
    };
    if (native) body.format = ALERT_SCHEMA;
    let res;
    try {
      res = await fetch(`${baseUrl || "http://localhost:11434"}/api/chat`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal
      });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new Error("Can't reach Ollama at localhost:11434. Is the Ollama app running?");
    }
    if (res.status === 403) throw httpError("Ollama", 403, "origin blocked. Set the environment variable OLLAMA_ORIGINS=chrome-extension://* and restart Ollama.");
    if (!res.ok) throw httpError("Ollama", res.status, (await res.text()).slice(0, 300));
    let text = "";
    const usage = { inTok: 0, outTok: 0 };
    await readLines(res.body, (line) => {
      const j = JSON.parse(line);
      if (j.error) throw new Error("Ollama: " + j.error);
      const t = j.message?.content;
      if (t) { text += t; onToken(t); }
      if (j.done) { usage.inTok = j.prompt_eval_count || 0; usage.outTok = j.eval_count || 0; }
    });
    return { text, usage };
  }

  // ---------- 4. Stream -> validate -> retry once with the errors ----------
  async function runStructured(opts) {
    const { provider, model, apiKey, baseUrl, request, prices, native = true, signal } = opts;
    const onToken = opts.onToken || (() => {});
    const onEvent = opts.onEvent || (() => {});
    const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
    const transport = provider === "gemini" ? streamGemini : streamOllama;
    const system = buildSystemPrompt(prices);
    const messages = [{ role: "user", content: request }];
    const t0 = now();
    let ttftMs = null;
    const attempts = [];
    const usage = { inTok: 0, outTok: 0 };

    for (let attempt = 1; attempt <= 2; attempt++) {
      onEvent({ type: "attempt", attempt });
      const ta = now();
      const r = await transport({
        model, apiKey, baseUrl, system, messages, native, signal,
        onToken: (t) => { if (ttftMs === null) ttftMs = now() - t0; onToken(t, attempt); }
      });
      usage.inTok += r.usage.inTok;
      usage.outTok += r.usage.outTok;
      const v = parseAndValidate(r.text);
      attempts.push({ attempt, raw: r.text, parsed: v.parsed, valid: !v.errors.length, errors: v.errors, ms: Math.round(now() - ta) });
      onEvent({ type: "validated", attempt, errors: v.errors });
      if (!v.errors.length) return { ok: true, data: v.data, attempts, usage, latencyMs: Math.round(now() - t0), ttftMs: Math.round(ttftMs) };
      if (attempt === 1) {
        messages.push({ role: "assistant", content: r.text }, { role: "user", content: retryMessage(v.errors) });
        onEvent({ type: "retry", errors: v.errors });
      }
    }
    return { ok: false, data: null, attempts, usage, latencyMs: Math.round(now() - t0), ttftMs: ttftMs == null ? null : Math.round(ttftMs) };
  }

  const api = { ALERT_SCHEMA, INDICES, buildSystemPrompt, parseAndValidate, retryMessage, streamGemini, streamOllama, runStructured };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.LLM = api;
})(typeof self !== "undefined" ? self : globalThis);
