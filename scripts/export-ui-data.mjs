// Run the agent on the real dataset and export everything the console needs.
// The UI never computes these numbers itself — it displays what actually happened.
import { readFileSync, writeFileSync } from "node:fs";
import { IR } from "../src/ir.mjs";
import { Anneal } from "../src/agent.mjs";
import { describeRule } from "../src/induce.mjs";
import { extract, netBenefit, FEATURES, N_FEATURES } from "../src/xlayer-features.mjs";
import { induce } from "../src/induce.mjs";
import { search } from "../src/search.mjs";
import { encodeBody } from "../src/tapnet.mjs";
import { evaluate, bitsOf } from "../src/sim.mjs";

const PENALTY = 5, BATCH = 1500;
const hex = b => Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");

/** FNV-1a over a circuit's entire truth table. The page recomputes this with its
 *  own evaluator and compares, so it can prove it is reading the real netlist
 *  correctly rather than asking to be believed. */
function truthDigest(circuit, nIn) {
  let h = 0x811c9dc5;
  for (let m = 0; m < (1 << nIn); m++) {
    h ^= evaluate(circuit, bitsOf(m, nIn))[0];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const rows = readFileSync(new URL("../fixtures/xlayer-txs.jsonl", import.meta.url).pathname, "utf8")
  .split("\n").filter(Boolean).map(l => JSON.parse(l));
const data = extract(rows);
const reverts = data.filter(d => !d.label).length;

const ir = new IR(N_FEATURES);
const agent = new Anneal(ir.emit([ir.ONE]), N_FEATURES, {
  utility: s => netBenefit(s, PENALTY), utilityName: "net benefit",
  minUtilityGain: 1.0, minEvidence: 3000, minSupport: 25, minHits: 10,
  minPrecision: 0.5, iterations: 40,
});

const batches = [];
for (let i = 0; i < data.length; i += BATCH) batches.push(data.slice(i, i + BATCH));

const log = [];
// The streaming total: each batch scored by the circuit live BEFORE it was seen.
const pq = { caught: 0, misses: 0, falseBlocks: 0, negatives: 0, n: 0 };
for (const b of batches) {
  const e = agent.tick(b.map(d => ({ input: d.input, label: d.label })));
  const neg = e.live.negatives ?? 0;
  pq.caught += neg - e.live.misses; pq.misses += e.live.misses;
  pq.falseBlocks += e.live.falseBlocks; pq.negatives += neg; pq.n += e.live.n;
  log.push({
    batch: e.batch, seen: e.seen, generation: e.generation,
    caught: e.live.caught, misses: e.live.misses, falseBlocks: e.live.falseBlocks,
    net: +netBenefit(e.live, PENALTY).toFixed(2),
    action: e.action, detail: e.detail,
    rules: (e.proposal?.rules || []).map(r => ({
      text: describeRule(r, FEATURES), precision: +(r.precision * 100).toFixed(0),
      corrects: r.corrects, target: r.target,
    })),
    promoted: e.promoted ? e.promoted.index : null,
  });
}

// The final policy replayed over the whole stream. This is an IN-SAMPLE figure:
// it includes the batches whose evidence induced the policy, so it measures fit,
// not performance. The site shows it labelled as a ceiling, beside the streaming
// number above and the held-out number below.
const live = agent.live;
let caught = 0, missed = 0, fblock = 0, gasSaved = 0, gasBlocked = 0;
for (const d of data) {
  const allow = evaluate(live, bitsOf(d.input, N_FEATURES))[0];
  if (!d.label && !allow) { caught++; gasSaved += d.row.gasUsed * d.row.gasPrice; }
  else if (!d.label && allow) missed++;
  else if (d.label && !allow) { fblock++; gasBlocked += d.row.gasUsed * d.row.gasPrice; }
}

/* A clean split, and the rule that has to be beaten.
   Train on the first half, freeze, score on the half the agent never saw — and
   score a four-literal hand-written rule over the same features on that same
   half. If the hand rule wins, the page says so. */
const half = Math.floor(data.length / 2);
const heldAgent = new Anneal(ir.emit([ir.ONE]), N_FEATURES, {
  utility: s => netBenefit(s, PENALTY), utilityName: "net benefit",
  minUtilityGain: 1.0, minEvidence: 3000, minSupport: 25, minHits: 10,
  minPrecision: 0.5, iterations: 40,
});
for (let i = 0; i < half; i += BATCH) {
  heldAgent.tick(data.slice(i, Math.min(i + BATCH, half)).map(d => ({ input: d.input, label: d.label })));
}
const testSet = data.slice(half);
const scoreOn = (decide, slice) => {
  let c = 0, m = 0, fb = 0;
  for (const d of slice) {
    const bits = bitsOf(d.input, N_FEATURES);
    const block = decide(bits);
    if (!d.label && block) c++; else if (!d.label && !block) m++;
    else if (d.label && block) fb++;
  }
  const neg = c + m, pos = slice.length - neg;
  return { caught: c, missed: m, fblock: fb,
    catchRate: +(c / neg * 100).toFixed(1),
    falseBlockRate: +(fb / pos * 100).toFixed(2),
    net: +(((c - PENALTY * fb) / slice.length) * 1000).toFixed(2) };
};
const FIDX = n => FEATURES.indexOf(n);
const holdout = scoreOn(b => !evaluate(heldAgent.live, b)[0], testSet);
const baseline = {
  rule: "selector-flaky & target-flaky & !calldata-big & value-zero",
  ...scoreOn(b => !!(b[FIDX("selector-flaky")] && b[FIDX("target-flaky")] &&
                     !b[FIDX("calldata-big")] && b[FIDX("value-zero")]), testSet),
};

// A slice of real traffic for the live view, kept small and weighted so the
// rarer blocked cases actually appear on screen.
const blocked = data.filter(d => evaluate(live, bitsOf(d.input, N_FEATURES))[0] === 0);
const allowed = data.filter(d => evaluate(live, bitsOf(d.input, N_FEATURES))[0] === 1);
const pick = (arr, n) => Array.from({ length: Math.min(n, arr.length) }, (_, i) =>
  arr[Math.floor(i * arr.length / Math.min(n, arr.length))]);
const stream = [...pick(blocked, 90), ...pick(allowed, 210)]
  .map(d => ({ i: d.input, l: d.label, to: d.row.to.slice(0, 10), b: d.row.b }))
  .sort(() => 0.5 - Math.random());

const out = {
  generatedAt: new Date().toISOString(),
  features: FEATURES,
  penalty: PENALTY,
  dataset: {
    transactions: data.length, reverts,
    revertRate: +(reverts / data.length * 100).toFixed(2),
    firstBlock: rows[0].b, lastBlock: rows[rows.length - 1].b,
    senders: new Set(rows.map(r => r.from)).size,
    destinations: new Set(rows.map(r => r.to)).size,
  },
  generations: agent.generations.map(g => ({
    index: g.index, nand: g.nand, latch: g.latch, depth: g.depth, cost: g.cost,
    bytes: g.bytes, area: g.area, reason: g.reason, spentOKB: g.spentOKB,
    utility: g.utility === undefined ? null : +g.utility.toFixed(2),
    netlist: hex(encodeBody(g.circuit)), nIn: g.circuit.nIn, nOut: g.circuit.nOut,
    digest: truthDigest(g.circuit, g.circuit.nIn),
  })),
  log,
  // The headline is the streaming number. `inSample` is kept so the gap between
  // the two stays visible on the page rather than being quietly dropped.
  final: {
    caught: pq.caught, missed: pq.misses, fblock: pq.falseBlocks, reverts,
    catchRate: +(pq.caught / pq.negatives * 100).toFixed(1),
    falseBlockRate: +(pq.falseBlocks / (pq.n - pq.negatives) * 100).toFixed(2),
    gasSavedOKB: +(gasSaved / 1e18).toFixed(6),
    gasBlockedOKB: +(gasBlocked / 1e18).toFixed(6),
    spentOKB: +agent.spentOKB.toFixed(4),
    inSample: {
      caught, missed, fblock,
      catchRate: +(caught / reverts * 100).toFixed(1),
      falseBlockRate: +(fblock / (data.length - reverts) * 100).toFixed(2),
    },
    holdout, baseline,
  },
  stream,
  // Every observation, counted up by input pattern: [pattern, seen, failed].
  // Only 79 patterns occur in 36,320 transactions, so the entire evidence base
  // fits in under a kilobyte. Rule induction and scoring depend only on these
  // counts, so the browser can rebuild the dataset exactly rather than
  // approximately, and recompute a policy from scratch in front of the visitor.
  hist: (function(){
    const h = new Map();
    for (const d of data) { const e = h.get(d.input) || [0,0]; e[0]++; if (!d.label) e[1]++; h.set(d.input, e); }
    return [...h.entries()].map(([k,v]) => [k, v[0], v[1]]);
  })(),
};

// The real search that produced the final policy, step by step.
const finalTarget = induce(agent.generations[agent.generations.length - 2].circuit, agent.store, {
  minSupport: 25, minHits: 10, minPrecision: 0.5,
});
const trace = [];
search([finalTarget.table], N_FEATURES, {
  iterations: 40, seed: agent.generations.length * 101,
  onStep: h => trace.push({ i: h.iteration, s: h.strategy, c: h.cost, b: h.best, g: h.nand, d: h.depth, a: h.area }),
});
out.search = trace;

const path = new URL("../ui/data.json", import.meta.url).pathname;
writeFileSync(path, JSON.stringify(out));
console.log(`generations ${out.generations.length}, batches ${log.length}, stream ${stream.length}`);
console.log(`streaming: caught ${out.final.caught}/${reverts} (${out.final.catchRate}%), false blocks ${out.final.fblock} (${out.final.falseBlockRate}%)`);
console.log(`held out:  ${holdout.catchRate}% caught, ${holdout.falseBlockRate}% blocked, net ${holdout.net}`);
console.log(`baseline:  ${baseline.catchRate}% caught, ${baseline.falseBlockRate}% blocked, net ${baseline.net}  <- hand-written rule`);
console.log(`in-sample ceiling: ${out.final.inSample.catchRate}% (not a result)`);
console.log(`written ${path} (${(JSON.stringify(out).length / 1024).toFixed(0)} KB)`);
