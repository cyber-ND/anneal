// Proof that no feature depends on the future.
//
// An earlier version of this file asserted that features computed over the
// first K rows equal features computed over all rows and truncated to K. That
// test cannot fail. The extractor is a single forward loop, so the identity
// holds by construction for ANY feature — including one defined as `r.ok === 0`,
// which is literally the label. A check that passes for a cheating feature
// proves nothing, so it has been replaced by tests that can actually fail.
//
// The real rule is narrower than "no lookahead": a feature for transaction i
// may depend on the outcomes of transactions 0..i-1, but never on i's own.
import { readFileSync } from "node:fs";
import { IR } from "../src/ir.mjs";
import { Anneal } from "../src/agent.mjs";
import { extract, netBenefit, FEATURES, N_FEATURES } from "../src/xlayer-features.mjs";

const path = new URL("../fixtures/xlayer-txs.jsonl", import.meta.url).pathname;
const rows = readFileSync(path, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
const full = extract(rows);
let failures = 0;
const ok = (cond, name, detail = "") => {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  if (!cond) failures++;
};

/* 1. The decisive test: a transaction's own outcome must not reach its own
      features. Flip one receipt from success to failure and back, and the
      features for that very transaction — and every one before it — must come
      out byte-identical. This is the test the old file was missing, and it is
      the one that catches a feature that peeks at its own label. */
const probes = [0, 1, 7, 113, 900, 5_000, 12_345, 20_000, 30_000, rows.length - 1];
let ownLeak = -1, pastLeak = -1, futureMoved = 0;

for (const i of probes) {
  const flipped = rows.map((r, k) => k === i ? { ...r, ok: r.ok ? 0 : 1 } : r);
  const out = extract(flipped);
  if (out[i].input !== full[i].input) { ownLeak = i; break; }
  for (let j = 0; j < i; j++) {
    if (out[j].input !== full[j].input) { pastLeak = j; break; }
  }
  if (pastLeak !== -1) break;
  if (out.some((d, k) => k > i && d.input !== full[k].input)) futureMoved++;
}

ok(ownLeak === -1, "a transaction's own outcome does not reach its own features",
   ownLeak === -1 ? `${probes.length} receipts flipped` : `row ${ownLeak} changed when its own receipt flipped`);
ok(pastLeak === -1, "flipping a receipt never changes an earlier transaction",
   pastLeak === -1 ? "no backwards influence" : `row ${pastLeak} moved`);
ok(futureMoved > 0, "flipping a receipt does change later transactions (history is live)",
   `${futureMoved} of ${probes.length} probes moved something downstream`);

/* 2. No field that only exists after the transaction ran may reach the features.
      Not a hardcoded check for one field name: everything outside the set a
      sender knows BEFORE broadcasting is tampered with, one at a time. */
const KNOWN_BEFORE = new Set(["to", "from", "value", "inputLen", "gas", "nonce", "sel", "code", "b"]);
const after = [...new Set(rows.flatMap(r => Object.keys(r)))].filter(k => !KNOWN_BEFORE.has(k) && k !== "ok");
const leaked = [];
for (const field of after) {
  const tampered = extract(rows.map(r => ({ ...r, [field]: typeof r[field] === "number" ? 999999999 : "0xdeadbeef" })));
  if (tampered.some((d, i) => d.input !== full[i].input)) leaked.push(field);
}
ok(leaked.length === 0, `no post-execution field reaches the features`,
   leaked.length ? "leaked: " + leaked.join(", ") : `${after.length} tampered: ${after.join(", ") || "(none)"}`);

/* 3. End-to-end: destroy the relationship between features and outcomes and the
      agent must find nothing worth deploying. If it still scores well on
      shuffled labels, it is reading something it should not be. */
const seedRand = (() => { let s = 0x2f6e2b1; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })();
const perm = rows.map(r => r.ok);
for (let i = perm.length - 1; i > 0; i--) {
  const j = Math.floor(seedRand() * (i + 1));
  [perm[i], perm[j]] = [perm[j], perm[i]];
}
const shuffled = extract(rows.map((r, i) => ({ ...r, ok: perm[i] })));

const run = data => {
  const ir = new IR(N_FEATURES);
  const agent = new Anneal(ir.emit([ir.ONE]), N_FEATURES, {
    utility: s => netBenefit(s, 5), utilityName: "net benefit",
    minUtilityGain: 1.0, minEvidence: 3000, minSupport: 25, minHits: 10,
    minPrecision: 0.5, iterations: 40,
  });
  const acc = { caught: 0, fb: 0, n: 0 };
  for (let i = 0; i < data.length; i += 1500) {
    const e = agent.tick(data.slice(i, i + 1500).map(d => ({ input: d.input, label: d.label })));
    const neg = e.live.negatives ?? 0;
    acc.caught += neg - e.live.misses; acc.fb += e.live.falseBlocks; acc.n += e.live.n;
  }
  return { net: ((acc.caught - 5 * acc.fb) / acc.n) * 1000, gens: agent.generations.length };
};

const real = run(full);
const noise = run(shuffled);
ok(noise.net < 1.0, "on shuffled outcomes the agent earns nothing",
   `real ${real.net.toFixed(2)} net/1k over ${real.gens} generations, shuffled ${noise.net.toFixed(2)} over ${noise.gens}`);
ok(real.net > 5 * Math.max(noise.net, 0.1), "the real signal is far above that floor",
   `${real.net.toFixed(2)} vs ${noise.net.toFixed(2)}`);

console.log(`\n${FEATURES.length} features, ${rows.length.toLocaleString("en-US")} transactions — ${failures ? failures + " FAILURE(S)" : "no leakage"}`);
process.exit(failures ? 1 : 0);
