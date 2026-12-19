// USD per 1M tokens, Gemini API paid Standard tier (text), as listed on
// https://ai.google.dev/gemini-api/docs/pricing on 2026-12-12. All of these also have a free tier,
// so the benchmark's *actual* cost is $0; this table gives the paid-tier equivalent.
// Note: 3.8 / 3.6 Flash double to $1.50 / $7.50 on 2027-01-01.
const PRICES = {
  "gemini-3.8-flash":      { in: 0.75, out: 3.75, note: "intro price through 2026-12-31" },
  "gemini-3.6-flash":      { in: 0.75, out: 3.75, note: "intro price through 2026-12-31" },
  "gemini-3.5-flash-lite": { in: 0.30, out: 2.50, note: "" },
  "gemini-3.1-flash-lite": { in: 0.25, out: 1.50, note: "" }
};
module.exports = { PRICES };
