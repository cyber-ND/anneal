// Day 2 benchmark. Every circuit here is synthesised from a truth table,
// proven over the entire input space, and scored with the protocol's own metric.
import { tableFrom } from "../src/boolean.mjs";
import { search } from "../src/search.mjs";
import { synthesize } from "../src/synth.mjs";
import { report, cost } from "../src/cost.mjs";
import { proveEquivalent } from "../src/verify.mjs";
import { rng } from "../src/ir.mjs";
import { encodeBody } from "../src/tapnet.mjs";
import { tapeoutFee, dryRunTapeout } from "../src/chain.mjs";

const TEST_CPU = "0x839bdd6fa7a66416a609a735e11de5411b98574e";
const FUNDED = "0x571d447f4f24688ec35ccf07f1d6993655f6af15";

const BENCH = [
  { name: "xor2", nIn: 2, outs: [b => b[0] ^ b[1]] },
  { name: "majority3", nIn: 3, outs: [b => (b[0] + b[1] + b[2]) >= 2 ? 1 : 0] },
  { name: "parity5", nIn: 5, outs: [b => b.reduce((a, x) => a ^ x, 0)] },
  { name: "adder3 (sum+carry)", nIn: 3, outs: [
      b => b[0] ^ b[1] ^ b[2],
      b => ((b[0] + b[1] + b[2]) >= 2 ? 1 : 0),
  ]},
  { name: "compare4 (a>b)", nIn: 8, outs: [b => {
      const a = b[0] | (b[1] << 1) | (b[2] << 2) | (b[3] << 3);
      const c = b[4] | (b[5] << 1) | (b[6] << 2) | (b[7] << 3);
      return a > c ? 1 : 0;
  }]},
  // The shape ANNEAL actually ships: a boolean policy over risk features.
  { name: "risk policy (12 features)", nIn: 12, outs: [b => {
      const [age, firstSeen, unverified, mixer, outflow, infApproval,
             peerFlag, dormant, burst, newContract, lowLiq, night] = b;
      const block =
        (unverified && mixer) ||
        (infApproval && (newContract || lowLiq)) ||
        (outflow && burst && !dormant) ||
        (age && firstSeen && peerFlag) ||
        (night && mixer && outflow);
      return block ? 0 : 1; // 1 = allow
  }]},
];

const fmt = n => n.toLocaleString("en-US");
let failures = 0;

console.log("\nSynthesis benchmark — every result proven over the whole input space");
console.log("=".repeat(78));
console.log(
  "circuit".padEnd(26) + "baseline C".padStart(12) + "best C".padStart(12) +
  "gain".padStart(9) + "  gates/depth".padEnd(14) + "strategy"
);
console.log("-".repeat(78));

for (const b of BENCH) {
  const tables = b.outs.map(fn => tableFrom(b.nIn, fn));

  // Baseline: first strategy, first seed, no search at all.
  const r0 = rng(1);
  const base = synthesize("sop", tables, b.nIn, r0, Array.from({ length: b.nIn }, (_, i) => i));
  const baseCircuit = base.ir.emit(base.outs);
  const baseCost = cost(baseCircuit);

  const { best, history, arms } = search(tables, b.nIn, { iterations: 48, seed: 7 });

  // Independent proof of the winner, against the original predicate rather
  // than the tables the search used.
  const proof = proveEquivalent(best.circuit, bits => b.outs.map(fn => fn(bits)));
  if (!proof.ok) failures++;

  const gain = ((1 - best.cost / baseCost) * 100);
  console.log(
    b.name.padEnd(26) +
    fmt(baseCost).padStart(12) +
    fmt(best.cost).padStart(12) +
    (gain >= 0 ? gain.toFixed(0) + "%" : "—").padStart(9) +
    `  ${best.nand}g / d${best.depth}`.padEnd(14) +
    best.strategy + (proof.ok ? "" : "  *** PROOF FAILED ***")
  );

  // Where the search chose to spend its budget, best-first.
  const spend = arms.slice().sort((x, y) => x.best - y.best)
    .map(a => `${a.name} ${a.pulls}x${a.best < Infinity ? "/" + fmt(a.best) : ""}`).join("  ");
  console.log("  ".padEnd(26) + `proved ${fmt(proof.checked)}/${fmt(proof.total)} inputs`);
  console.log("  ".padEnd(26) + spend);
}

console.log("=".repeat(78));

// The headline circuit, checked against mainnet for free.
const risk = BENCH[BENCH.length - 1];
const tables = risk.outs.map(fn => tableFrom(risk.nIn, fn));
const { best } = search(tables, risk.nIn, { iterations: 48, seed: 7 });
const body = encodeBody(best.circuit);
console.log(`\nRisk policy netlist: ${body.length} bytes, ${best.nand} gates, depth ${best.depth}, C = ${fmt(best.cost)}`);

try {
  const fee = await tapeoutFee(TEST_CPU);
  const res = await dryRunTapeout(TEST_CPU, body, best.circuit.nIn, best.circuit.nOut, FUNDED, fee);
  console.log(res.accepted
    ? `X Layer accepts it (dry run, nothing spent). Tape-out would cost ${Number(fee) / 1e18} OKB.`
    : `X Layer rejected it: ${res.reason}`);
  if (!res.accepted) failures++;
} catch (e) {
  console.log(`chain check unavailable: ${e.message}`);
}

console.log(failures ? `\n${failures} FAILURE(S)` : "\nAll circuits proven correct.");
process.exit(failures ? 1 : 0);
