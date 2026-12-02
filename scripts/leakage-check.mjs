// Proof that no feature depends on the future.
//
// If features are strictly causal, then computing them over the first K
// transactions must give byte-identical results to computing them over the whole
// file and taking the first K. Any lookahead — a global revert rate, a
// destination's eventual reputation — breaks this immediately.
import { readFileSync } from "node:fs";
import { extract, FEATURES } from "../src/xlayer-features.mjs";

const path = new URL("../fixtures/xlayer-txs.jsonl", import.meta.url).pathname;
const rows = readFileSync(path, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));

const full = extract(rows);
let failures = 0;

for (const K of [1, 10, 500, 5000, 20000, rows.length - 1]) {
  const prefix = extract(rows.slice(0, K));
  let mismatch = -1;
  for (let i = 0; i < K; i++) {
    if (prefix[i].input !== full[i].input || prefix[i].label !== full[i].label) { mismatch = i; break; }
  }
  const ok = mismatch === -1;
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  first ${K.toLocaleString("en-US")} transactions identical in isolation` +
    (ok ? "" : `  (diverges at ${mismatch})`));
}

// A receipt-derived field must never reach the features.
const withGas = rows.map(r => ({ ...r, gasUsed: 999999999 }));
const tampered = extract(withGas);
const same = tampered.every((d, i) => d.input === full[i].input);
console.log(`  ${same ? "PASS" : "FAIL"}  features ignore gasUsed (a receipt field)`);
if (!same) failures++;

const flipped = rows.map(r => ({ ...r, ok: 1 }));
const noReverts = extract(flipped);
const differs = noReverts.some((d, i) => d.input !== full[i].input);
console.log(`  ${differs ? "PASS" : "FAIL"}  history features do depend on past outcomes (sanity: they are not inert)`);
if (!differs) failures++;

console.log(`\n${FEATURES.length} features, ${rows.length.toLocaleString("en-US")} transactions — ${failures ? failures + " FAILURE(S)" : "no leakage"}`);
process.exit(failures ? 1 : 0);
