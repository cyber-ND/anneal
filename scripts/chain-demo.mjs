// ANNEAL on real X Layer traffic.
//
// Nothing here is simulated. The transactions are real, the outcomes are real
// (receipt.status), the features are computed only from what was knowable before
// each transaction was sent, and the circuits are real netlists the chain accepts.
//
// The agent starts with no policy at all — it allows everything — and has to
// learn when to refuse from outcomes alone.
import { readFileSync } from "node:fs";
import { IR } from "../src/ir.mjs";
import { Anneal } from "../src/agent.mjs";
import { describeRule } from "../src/induce.mjs";
import { extract, netBenefit, FEATURES, N_FEATURES } from "../src/xlayer-features.mjs";
import { encodeBody } from "../src/tapnet.mjs";
import { evaluate, bitsOf } from "../src/sim.mjs";
import { tapeoutFee, dryRunTapeout } from "../src/chain.mjs";

const TEST_CPU = "0x839bdd6fa7a66416a609a735e11de5411b98574e";
const FUNDED = "0x571d447f4f24688ec35ccf07f1d6993655f6af15";
const PENALTY = 5; // blocking a good transaction is treated as 5x worse than missing a revert

const path = new URL("../fixtures/xlayer-txs.jsonl", import.meta.url).pathname;
const rows = readFileSync(path, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l));
const data = extract(rows);

const reverts = data.filter(d => !d.label).length;
const fmt = n => n.toLocaleString("en-US");
const okb = wei => (wei / 1e18);

console.log("\nANNEAL on real X Layer traffic");
console.log("=".repeat(86));
console.log(`${fmt(data.length)} transactions, blocks ${rows[0].b}..${rows[rows.length - 1].b}`);
console.log(`${reverts} reverted (${(reverts / data.length * 100).toFixed(2)}%) — the label is receipt.status, nothing assigned by us`);
console.log(`Objective: net benefit per 1,000 txs, where blocking a good tx costs ${PENALTY}x missing a revert`);
console.log(`Starting policy: allow everything (net benefit 0.00 by construction)\n`);

// Generation 1: no policy. Allow everything.
const ir = new IR(N_FEATURES);
const allowAll = ir.emit([ir.ONE]);

const agent = new Anneal(allowAll, N_FEATURES, {
  utility: s => netBenefit(s, PENALTY),
  utilityName: "net benefit",
  minUtilityGain: 1.0,       // must be worth at least 1 caught revert per 1,000 txs
  minEvidence: 3000,
  minSupport: 25,
  minHits: 10,
  minPrecision: 0.5,         // at a 1% base rate, 50% precision is already 50x lift
  iterations: 40,
});

const BATCH = 1500;
const batches = [];
for (let i = 0; i < data.length; i += BATCH) batches.push(data.slice(i, i + BATCH));

console.log("batch     seen   gen   caught   missed   fblock    net/1k   action      detail");
console.log("-".repeat(86));

for (const b of batches) {
  const e = agent.tick(b.map(d => ({ input: d.input, label: d.label })));
  const s = e.live;
  console.log(
    String(e.batch).padStart(5) + fmt(e.seen).padStart(9) + String(e.generation).padStart(6) +
    String(s.caught).padStart(9) + String(s.misses).padStart(9) + String(s.falseBlocks).padStart(9) +
    netBenefit(s, PENALTY).toFixed(2).padStart(10) + "   " + e.action.padEnd(11) + e.detail
  );
  if (e.proposal?.rules) {
    for (const r of e.proposal.rules) {
      console.log(" ".repeat(48) + "rule: " + describeRule(r, FEATURES) +
        `  (precision ${(r.precision * 100).toFixed(0)}%, corrects ${r.corrects})`);
    }
  }
  if (e.promoted) {
    console.log(" ".repeat(48) + `-> gen ${e.promoted.index}: ${e.promoted.nand} gates, depth ${e.promoted.depth}, ` +
      `C = ${fmt(e.promoted.cost)}, ${e.promoted.bytes} bytes`);
  }
}

/* ---- what the final policy would have done to the whole stream ---- */
const live = agent.live;
let caught = 0, missed = 0, fblock = 0, gasSaved = 0, gasBlocked = 0;
for (const d of data) {
  const allow = evaluate(live, bitsOf(d.input, N_FEATURES))[0];
  if (!d.label && !allow) { caught++; gasSaved += d.row.gasUsed * d.row.gasPrice; }
  else if (!d.label && allow) missed++;
  else if (d.label && !allow) { fblock++; gasBlocked += d.row.gasUsed * d.row.gasPrice; }
}

console.log("\nLineage");
console.log("-".repeat(86));
console.log("gen   gates  depth        C   bytes      net/1k   spent    reason");
for (const g of agent.generations) {
  console.log(
    String(g.index).padStart(3) + String(g.nand).padStart(7) + String(g.depth).padStart(7) +
    fmt(g.cost).padStart(9) + String(g.bytes).padStart(8) +
    (g.utility === undefined ? "—" : g.utility.toFixed(2)).padStart(12) +
    (g.spentOKB ? g.spentOKB.toFixed(4) : "—").padStart(8) + "    " + g.reason
  );
}

console.log("-".repeat(86));
console.log(`Final policy over all ${fmt(data.length)} transactions:`);
console.log(`  reverts caught   ${caught} of ${reverts}  (${(caught / reverts * 100).toFixed(1)}% of all reverts)`);
console.log(`  reverts missed   ${missed}`);
console.log(`  good txs blocked ${fblock}  (${(fblock / (data.length - reverts) * 100).toFixed(2)}% of good traffic)`);
console.log(`  wasted gas it would have prevented: ${okb(gasSaved).toFixed(6)} OKB`);
console.log(`  good-traffic gas it would have stopped: ${okb(gasBlocked).toFixed(6)} OKB`);
console.log(`  spent on tape-outs: ${agent.spentOKB.toFixed(4)} OKB`);

try {
  const body = encodeBody(live);
  const fee = await tapeoutFee(TEST_CPU);
  const res = await dryRunTapeout(TEST_CPU, body, live.nIn, live.nOut, FUNDED, fee);
  console.log(`\nFinal policy on X Layer: ${res.accepted ? "accepted" : "REJECTED — " + res.reason} (dry run, ${body.length} bytes)`);
} catch (e) {
  console.log(`\nchain check unavailable: ${e.message}`);
}
