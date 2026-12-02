// Day 3: the learning loop, end to end.
//
// ** THE WORLD HERE IS SIMULATED. ** Feature draws and outcome labels come from
// a hidden policy defined below, not from X Layer. That is deliberate: a hidden
// ground truth is the only way to measure whether the agent actually got better
// rather than merely more confident about the data it was shown. Swapping in
// real chain events means replacing sample() and trueLabel() — nothing else.
//
// What is NOT simulated: the circuits, the synthesis, the exhaustive proofs, the
// cost metric, and the netlist bytes. Those are the real thing throughout.
import { tableFrom } from "../src/boolean.mjs";
import { search } from "../src/search.mjs";
import { Anneal } from "../src/agent.mjs";
import { describeRule } from "../src/induce.mjs";
import { rng } from "../src/ir.mjs";
import { evaluate, bitsOf } from "../src/sim.mjs";
import { encodeBody } from "../src/tapnet.mjs";
import { tapeoutFee, dryRunTapeout } from "../src/chain.mjs";

const TEST_CPU = "0x839bdd6fa7a66416a609a735e11de5411b98574e";
const FUNDED = "0x571d447f4f24688ec35ccf07f1d6993655f6af15";
const N = 12;
const F = ["age<7d","first-seen","unverified","mixer<=3hop","outflow>90%","inf-approval",
           "peer-flag","dormant","burst-tx","new-contract","low-liq","night"];

/* ---- the hidden truth the agent is trying to discover (1 = allow) ---- */
const trueLabel = b => {
  const [age, firstSeen, unverified, mixer, outflow, infApproval,
         peerFlag, dormant, burst, newContract, lowLiq, night] = b;
  const block =
    (unverified && mixer) ||
    (infApproval && (newContract || lowLiq)) ||
    (outflow && burst && !dormant) ||
    (age && firstSeen && peerFlag) ||
    (night && mixer && outflow);
  return block ? 0 : 1;
};

/* ---- what actually got deployed: a cruder rule, missing three clauses ---- */
const deployedV1 = b => {
  const [, , unverified, mixer, , infApproval, , , , newContract] = b;
  const block = (unverified && mixer) || (infApproval && newContract);
  return block ? 0 : 1;
};

/* ---- realistic traffic: flags are sparse and not independent ---- */
const rand = rng(20261202);
const P = [0.25, 0.20, 0.22, 0.20, 0.35, 0.11, 0.15, 0.25, 0.30, 0.17, 0.13, 0.30];
function sample() {
  let input = 0;
  for (let i = 0; i < N; i++) if (rand() < P[i]) input |= 1 << i;
  return input;
}
const NOISE = 0.02; // 2% of outcomes are reported wrong
function observe(input) {
  const truth = trueLabel(bitsOf(input, N));
  return rand() < NOISE ? (truth ? 0 : 1) : truth;
}

const pct = x => (x * 100).toFixed(1) + "%";
const fmt = n => n.toLocaleString("en-US");

/* ---- deploy generation 1 ---- */
const v1Table = tableFrom(N, deployedV1);
const { best: g1 } = search([v1Table], N, { iterations: 32, seed: 3 });
const agent = new Anneal(g1.circuit, N);

/** True accuracy over the ENTIRE input space, weighted by how often each
 *  pattern actually occurs. Only knowable because the world is simulated. */
const truthTable = tableFrom(N, trueLabel);
const weights = new Float64Array(1 << N);
for (let m = 0; m < weights.length; m++) {
  let w = 1;
  for (let i = 0; i < N; i++) w *= ((m >> i) & 1) ? P[i] : 1 - P[i];
  weights[m] = w;
}
function trueAccuracy(circuit) {
  let acc = 0;
  for (let m = 0; m < truthTable.length; m++) {
    if (evaluate(circuit, bitsOf(m, N))[0] === truthTable[m]) acc += weights[m];
  }
  return acc;
}

console.log("\nANNEAL — learning loop");
console.log("*** Simulated traffic and outcomes. Circuits, proofs and costs are real. ***\n");
console.log(`Generation 1 deployed: ${g1.nand} gates, depth ${g1.depth}, C = ${fmt(g1.cost)}`);
console.log(`True accuracy of gen 1: ${pct(trueAccuracy(g1.circuit))}  (the agent cannot see this)\n`);

console.log("batch   seen   gen    acc    miss   fblock   action      detail");
console.log("-".repeat(88));

const BATCHES = 14, SIZE = 160;
for (let b = 0; b < BATCHES; b++) {
  const batch = Array.from({ length: SIZE }, () => {
    const input = sample();
    return { input, label: observe(input), t: Date.now() };
  });

  const e = agent.tick(batch);
  const line =
    String(e.batch).padStart(5) +
    fmt(e.seen).padStart(7) +
    String(e.generation).padStart(6) +
    pct(e.live.accuracy).padStart(8) +
    String(e.live.misses).padStart(7) +
    String(e.live.falseBlocks).padStart(8) +
    "   " + e.action.padEnd(11) +
    e.detail;
  console.log(line);
  if (e.proposal && e.proposal.rules) {
    for (const r of e.proposal.rules) console.log(" ".repeat(37) + "rule: " + describeRule(r, F) +
      `  (precision ${(r.precision * 100).toFixed(0)}%, corrects ${r.corrects})`);
  }
  if (e.promoted) {
    console.log(" ".repeat(37) + `-> gen ${e.promoted.index}: ${e.promoted.nand} gates, depth ${e.promoted.depth}, ` +
      `C = ${fmt(e.promoted.cost)}, ${e.promoted.bytes} bytes, ${e.promoted.corrections} corrections`);
  }
}

/* ---- lineage ---- */
console.log("\nLineage");
console.log("-".repeat(88));
console.log("gen   gates  depth        C    bytes   true acc   spent      reason");
for (const g of agent.generations) {
  console.log(
    String(g.index).padStart(3) +
    String(g.nand).padStart(7) +
    String(g.depth).padStart(7) +
    fmt(g.cost).padStart(9) +
    String(g.bytes).padStart(9) +
    pct(trueAccuracy(g.circuit)).padStart(11) +
    (g.spentOKB ? g.spentOKB.toFixed(4) : "—").padStart(9) +
    "   " + g.reason
  );
}

const first = agent.generations[0], last = agent.generations[agent.generations.length - 1];
const a0 = trueAccuracy(first.circuit), a1 = trueAccuracy(last.circuit);
console.log("-".repeat(88));
console.log(`True accuracy ${pct(a0)} -> ${pct(a1)}  (+${((a1 - a0) * 100).toFixed(1)} points)`);
console.log(`Total spent: ${agent.spentOKB.toFixed(4)} OKB across ${agent.generations.length - 1} tape-out(s)`);
console.log(`Decisions are free to verify: eval() is a read, so anyone can reproduce any of them.`);

/* ---- would the chain take the final generation? ---- */
try {
  const body = encodeBody(last.circuit);
  const fee = await tapeoutFee(TEST_CPU);
  const res = await dryRunTapeout(TEST_CPU, body, last.circuit.nIn, last.circuit.nOut, FUNDED, fee);
  console.log(`\nFinal generation on X Layer: ${res.accepted ? "accepted" : "REJECTED — " + res.reason} (dry run, ${body.length} bytes)`);
} catch (e) {
  console.log(`\nchain check unavailable: ${e.message}`);
}
