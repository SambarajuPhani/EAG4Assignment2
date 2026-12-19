#!/usr/bin/env node
// Shows the validator accepting a good reply and rejecting bad ones, plus the retry message
// the model gets back.   node bench/validator-demo.js
const L = require("../llm.js");

const show = (name, text) => {
  const r = L.parseAndValidate(text);
  console.log(`\n${name}: ${r.errors.length ? "REJECTED" : "VALID"}`);
  r.errors.forEach((e) => console.log("  - " + e));
};

show("1. Good reply",
  '{"alerts":[{"symbol":"INFY","exchange":"NSE","condition":"dropPct","value":3}],"unsupported":[],"summary":"Infosys down 3%"}');
show("2. Wrapped in markdown fences", '```json\n{"alerts":[]}\n```');
show("3. Missing field + value not in enum",
  '{"alerts":[{"symbol":"INFY","exchange":"NSE","condition":"under","value":3}],"summary":"x"}');
show("4. Business rules (bad ticker, 300%)",
  '{"alerts":[{"symbol":"Reliance Industries","exchange":"NSE","condition":"dropPct","value":300}],"unsupported":[],"summary":"x"}');

console.log("\nRetry message sent back to the model after case 3:\n" +
  L.retryMessage(L.parseAndValidate('{"alerts":[{"symbol":"INFY","exchange":"NSE","condition":"under","value":3}],"summary":"x"}').errors));
