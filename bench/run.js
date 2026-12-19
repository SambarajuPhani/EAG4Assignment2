#!/usr/bin/env node
// Runs the baseline task set against one model, using the exact llm.js the extension ships.
//
//   node bench/run.js --provider ollama --model qwen2.5:7b --mode native
//   node bench/run.js --provider gemini --model gemini-3.8-flash --mode prompt   (needs GEMINI_API_KEY)
//
// --mode native : the provider enforces the JSON schema (Gemini responseJsonSchema / Ollama format)
// --mode prompt : schema only described in the prompt; nothing enforced. Shows what validation + retry buys you.
// Writes bench/results/<provider>__<model>__<mode>.json; then run bench/report.js to rebuild RESULTS.md.

const fs = require("fs");
const path = require("path");
const LLM = require("../llm.js");
const { PRICES } = require("./prices.js");

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith("--") ? [...acc, [a.slice(2), arr[i + 1]]] : acc), [])
);
const provider = args.provider || "ollama";
const model = args.model || (provider === "gemini" ? "gemini-3.8-flash" : "qwen2.5:7b");
const mode = args.mode || "native";
const delayMs = Number(args.delay ?? (provider === "gemini" ? 4000 : 0)); // stay under free-tier rate limits
const only = args.only ? args.only.split(",") : null;
const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

if (provider === "gemini" && !apiKey) {
  console.error("Set GEMINI_API_KEY first (free key: https://aistudio.google.com/apikey).");
  process.exit(1);
}

const tasks = JSON.parse(fs.readFileSync(path.join(__dirname, "tasks.json"), "utf8")).filter((t) => !only || only.includes(t.id));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Success = the alert set matches the expected set exactly (order ignored, value within 1%),
// and, if the task contains something that is not a price alert, it was reported in "unsupported".
function grade(task, data) {
  if (!data) return { pass: false, why: "no valid JSON" };
  const key = (a) => `${a.symbol}|${LLM.INDICES.has(a.symbol) ? "*" : a.exchange}|${a.condition}`;
  const exp = task.expect.alerts;
  const got = [...data.alerts];
  if (got.length !== exp.length) return { pass: false, why: `expected ${exp.length} alerts, got ${got.length}: ${got.map(key).join(", ")}` };
  for (const e of exp) {
    const ek = key({ exchange: "NSE", ...e });
    const i = got.findIndex((g) => key(g) === ek && Math.abs(g.value - e.value) <= Math.abs(e.value) * 0.01);
    if (i < 0) return { pass: false, why: `missing ${ek} ${e.value}; got ${data.alerts.map((g) => key(g) + " " + g.value).join(", ")}` };
    got.splice(i, 1);
  }
  if (task.expect.unsupported && !data.unsupported.length) return { pass: false, why: "did not flag the unsupported part" };
  return { pass: true, why: "" };
}

async function runOnce(task) {
  // Rate-limit (429) and server (5xx) errors are retried with backoff; they are not model failures.
  for (let tries = 0; ; tries++) {
    try {
      return await LLM.runStructured({ provider, model, apiKey, native: mode === "native", request: task.request, prices: task.prices });
    } catch (e) {
      if ((e.status === 429 || e.status >= 500) && tries < 4) {
        const wait = 15000 * (tries + 1);
        console.log(`    ${e.status}: waiting ${wait / 1000}s…`);
        await sleep(wait);
        continue;
      }
      throw e;
    }
  }
}

(async () => {
  console.log(`\n${provider} / ${model} / mode=${mode} / ${tasks.length} tasks`);
  // Warm-up call (not recorded): loads a local model into GPU memory so latency is steady-state.
  // Skipped for cloud models: there is nothing to load, and it would spend free-tier daily quota.
  if (provider === "ollama") {
    process.stdout.write("warm-up… ");
    await runOnce({ request: "Alert me if Reliance falls below 1000" }).catch((e) => { console.error(e.message); process.exit(1); });
    console.log("done");
  }

  const results = [];
  let quotaGone = false;
  for (const task of tasks) {
    if (delayMs && results.length) await sleep(delayMs);
    let r, error = null;
    try { r = await runOnce(task); } catch (e) { error = e.message; }
    if (error && /exceeded your current quota/i.test(error)) {
      // Daily free-tier quota: stop and keep what finished. Rerun the rest later with --only.
      console.log(`  daily quota exhausted at ${task.id}; saving ${results.length} finished task(s).`);
      quotaGone = true;
      break;
    }
    const g = r ? grade(task, r.data) : { pass: false, why: error };
    const rec = {
      id: task.id,
      request: task.request,
      pass: g.pass,
      why: g.why,
      error,
      firstTryParsed: r ? r.attempts[0].parsed : false,
      firstTryValid: r ? r.attempts[0].valid : false,
      finalValid: r ? r.ok : false,
      retried: r ? r.attempts.length > 1 : false,
      latencyMs: r ? r.latencyMs : null,
      ttftMs: r ? r.ttftMs : null,
      inTok: r ? r.usage.inTok : 0,
      outTok: r ? r.usage.outTok : 0,
      attempts: r ? r.attempts : [],
      output: r ? r.data : null
    };
    results.push(rec);
    const flag = rec.pass ? "PASS" : "FAIL";
    const retry = rec.retried ? (rec.finalValid ? " (fixed by retry)" : " (retry failed)") : "";
    console.log(`  ${flag} ${task.id.padEnd(22)} ${String(rec.latencyMs ?? "-").padStart(6)}ms${retry}${rec.pass ? "" : "  ← " + rec.why}`);
  }

  const dir = path.join(__dirname, "results");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${provider}__${model.replace(/[^a-z0-9.-]/gi, "_")}__${mode}.json`);

  // Merge with an earlier run of the same model+mode, so `--only T10` or a quota-interrupted
  // run replaces just those tasks. Results stay in tasks.json order.
  const byId = new Map();
  if (fs.existsSync(file)) for (const x of JSON.parse(fs.readFileSync(file, "utf8")).results) byId.set(x.id, x);
  for (const x of results) byId.set(x.id, x);
  const order = JSON.parse(fs.readFileSync(path.join(__dirname, "tasks.json"), "utf8")).map((t) => t.id);
  const merged = order.filter((id) => byId.has(id)).map((id) => byId.get(id));

  const price = PRICES[model];
  const out = {
    provider, model, mode,
    ranAt: new Date().toISOString(),
    price: price || { in: 0, out: 0, note: provider === "ollama" ? "local model, no per-token cost" : "unknown" },
    results: merged
  };
  if (!results.length && !merged.length) { console.log("nothing finished; no file written."); process.exit(1); }
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  const pass = merged.filter((r) => r.pass).length;
  console.log(`\n${pass}/${merged.length} passed (of ${order.length} tasks) → ${path.relative(process.cwd(), file)}`);
  if (quotaGone) process.exit(2);
})();
