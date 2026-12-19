// "Ask AI" tab: plain-English request -> streamed LLM reply -> schema validation (retry once) -> alerts.
// Uses $, store, addItems, setMsg and render from popup.js, and LLM from llm.js.

const AI_DEFAULTS = { provider: "gemini", models: { gemini: "gemini-3.8-flash", ollama: "qwen2.5:7b" }, apiKey: "", native: true };
const GEMINI_MODELS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
let aiCfg = structuredClone(AI_DEFAULTS);
let aiAbort = null;

async function loadAiSettings() {
  const { ai = {} } = await store.get("ai");
  aiCfg = { ...AI_DEFAULTS, ...ai, models: { ...AI_DEFAULTS.models, ...(ai.models || {}) } };
  $("aiProvider").value = aiCfg.provider;
  $("aiKey").value = aiCfg.apiKey;
  $("aiNative").checked = aiCfg.native;
  applyProvider();
}

function saveAiSettings() {
  aiCfg.provider = $("aiProvider").value;
  aiCfg.models[aiCfg.provider] = $("aiModel").value.trim();
  aiCfg.apiKey = $("aiKey").value.trim();
  aiCfg.native = $("aiNative").checked;
  return store.set({ ai: aiCfg });
}

async function applyProvider() {
  const p = $("aiProvider").value;
  $("aiModel").value = aiCfg.models[p];
  $("aiKeyRow").hidden = p !== "gemini";
  const list = $("aiModels");
  list.innerHTML = "";
  let names = GEMINI_MODELS;
  if (p === "ollama") {
    try {
      const r = await fetch("http://localhost:11434/api/tags");
      names = (await r.json()).models.map((m) => m.name);
    } catch (_) { names = []; }
  }
  names.forEach((n) => list.appendChild(new Option(n)));
}

$("aiProvider").addEventListener("change", async () => { await applyProvider(); saveAiSettings(); });
["aiModel", "aiKey", "aiNative"].forEach((id) => $(id).addEventListener("change", saveAiSettings));
document.querySelectorAll(".ex").forEach((a) =>
  a.addEventListener("click", (e) => { e.preventDefault(); $("aiPrompt").value = a.textContent; })
);
$("aiPrompt").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("aiAsk").click(); });

// ---------- streaming view ----------
const streamEl = $("aiStream");
function streamAppend(text, cls) {
  const cursor = streamEl.querySelector(".cursor");
  const node = cls ? Object.assign(document.createElement("span"), { className: cls, textContent: text }) : document.createTextNode(text);
  streamEl.insertBefore(node, cursor);
  streamEl.scrollTop = streamEl.scrollHeight;
}
function streamReset() {
  streamEl.innerHTML = '<span class="cursor">&nbsp;</span>';
  $("aiStreamWrap").hidden = false;
}

// ---------- ask ----------
$("aiAsk").addEventListener("click", async () => {
  const request = $("aiPrompt").value.trim();
  if (!request) return;
  await saveAiSettings();

  // Give the model today's prices for stocks already on the watchlist, so "5% below current price" works.
  const { watchlist = [] } = await store.get("watchlist");
  const prices = {};
  watchlist.forEach((w) => { if (w.price != null) prices[w.symbol.replace(/\.(NS|BO)$/, "")] = w.price; });

  $("aiResult").innerHTML = "";
  $("aiMetrics").textContent = "";
  streamReset();
  $("aiAsk").disabled = true;
  $("aiStop").hidden = false;
  aiAbort = new AbortController();
  const started = performance.now();
  let tokens = 0;
  setMsg($("aiStatus"), `Asking ${aiCfg.models[aiCfg.provider]}…`, true);

  try {
    const r = await LLM.runStructured({
      provider: aiCfg.provider,
      model: aiCfg.models[aiCfg.provider],
      apiKey: aiCfg.apiKey,
      native: aiCfg.native,
      request, prices,
      signal: aiAbort.signal,
      onToken: (t) => {
        tokens++;
        streamAppend(t);
        $("aiMetrics").textContent = `${tokens} chunks · ${((performance.now() - started) / 1000).toFixed(1)}s`;
      },
      onEvent: (e) => {
        if (e.type === "validated") setMsg($("aiStatus"), e.errors.length ? `✗ Attempt ${e.attempt} failed validation` : `✓ Attempt ${e.attempt} passed schema validation`, !e.errors.length);
        if (e.type === "retry") streamAppend(`\n⟲ Invalid: ${e.errors.join("; ")}\n⟲ Retrying once with the error message…\n`, "retry");
      }
    });
    streamEl.querySelector(".cursor")?.remove();
    const tok = `${r.usage.inTok}→${r.usage.outTok} tokens`;
    $("aiMetrics").textContent = `first token ${(r.ttftMs / 1000).toFixed(2)}s · total ${(r.latencyMs / 1000).toFixed(2)}s · ${tok}`;
    if (!r.ok) {
      setMsg($("aiStatus"), `✗ Still invalid after a retry: ${r.attempts.at(-1).errors.join("; ")}`, false);
      return;
    }
    setMsg($("aiStatus"), `✓ Valid JSON on attempt ${r.attempts.length}${r.attempts.length > 1 ? " (fixed by retry)" : ""}`, true);
    showResult(r.data);
  } catch (e) {
    streamEl.querySelector(".cursor")?.remove();
    setMsg($("aiStatus"), e.name === "AbortError" ? "Stopped." : e.message, false);
  } finally {
    $("aiAsk").disabled = false;
    $("aiStop").hidden = true;
  }
});

$("aiStop").addEventListener("click", () => aiAbort?.abort());

// ---------- result card ----------
function showResult(data) {
  const card = document.createElement("div");
  card.className = "aiCard";
  const summary = Object.assign(document.createElement("div"), { className: "summary", textContent: data.summary });
  card.appendChild(summary);

  data.alerts.forEach((a, i) => {
    const label = document.createElement("label");
    const cb = Object.assign(document.createElement("input"), { type: "checkbox", checked: true });
    cb.dataset.i = i;
    const text = document.createElement("span");
    const exch = LLM.INDICES.has(a.symbol) ? "" : ` (${a.exchange})`;
    text.textContent = `${a.symbol}${exch}: ${CONDITIONS[a.condition].short(a.value)}`;
    label.append(cb, text);
    card.appendChild(label);
  });
  if (!data.alerts.length) card.appendChild(Object.assign(document.createElement("div"), { className: "hint", textContent: "No price alerts found in that request." }));
  if (data.unsupported.length)
    card.appendChild(Object.assign(document.createElement("div"), { className: "unsup", textContent: "⚠ Can't do: " + data.unsupported.join("; ") }));

  if (data.alerts.length) {
    const btn = Object.assign(document.createElement("button"), { textContent: `Add ${data.alerts.length} alert${data.alerts.length > 1 ? "s" : ""} to watchlist` });
    btn.addEventListener("click", async () => {
      const picked = [...card.querySelectorAll("input:checked")].map((cb) => data.alerts[cb.dataset.i]);
      if (!picked.length) return;
      btn.disabled = true;
      btn.textContent = "Adding…";
      const { added, failed } = await addItems(picked.map((a) => ({
        symbol: normalizeSymbol(a.symbol, a.exchange === "BSE" ? "BO" : "NS"),
        cond: a.condition,
        target: a.value
      })));
      btn.textContent = `Added ${added.length}` + (failed.length ? ` · not found: ${failed.join(", ")}` : " ✓");
      render();
    });
    card.appendChild(btn);
  }
  $("aiResult").appendChild(card);
}

loadAiSettings();
