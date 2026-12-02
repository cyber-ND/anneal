// The search. Given what a policy should compute, find the cheapest circuit
// that provably computes it.
//
// Cost is C = (g + 6s) * max(d,1)^3, so this is not a gate-count contest:
// a wide shallow circuit beats a compact deep one most of the time. Candidates
// come from several strategies and several random seeds, and nothing is kept
// unless it has been proven equivalent over the entire input space first.
import { rng } from "./ir.mjs";
import { synthesize, STRATEGIES } from "./synth.mjs";
import { cost, report } from "./cost.mjs";
import { evaluate, bitsOf } from "./sim.mjs";

/**
 * @param tables  one truth table per output
 * @param nIn     number of boolean inputs
 * @returns { best, history, rejected }  best = { circuit, cost, strategy, seed }
 */
export function search(tables, nIn, opts = {}) {
  let last = null;
  for (const step of searchIter(tables, nIn, opts)) last = step;
  if (!last) throw new Error("search: no candidate passed verification");
  return last.result;
}

/**
 * The same search, one candidate at a time.
 *
 * The browser drives this from an animation frame so a visitor can watch their
 * own circuit being designed instead of staring at a spinner. Node consumes it
 * in a loop. One implementation, so what the page shows is what the tests run.
 */
export function* searchIter(tables, nIn, { iterations = 60, seed = 1, onStep } = {}) {
  const rand = rng(seed);
  const history = [];
  let best = null, rejected = 0;

  // Strategies are arms of a bandit. Round-robin spends the same budget on a
  // shape that cannot work for this function as on the one that can, and adding
  // strategies then makes the search worse. Instead: try each once, then spend
  // the remaining budget where the returns are, keeping an exploration term so
  // a slow starter can still come back.
  const arms = STRATEGIES.map(name => ({ name, pulls: 0, reward: 0, best: Infinity }));

  for (let i = 0; i < iterations; i++) {
    let arm;
    if (i < arms.length) {
      arm = arms[i];
    } else {
      let bestScore = -Infinity;
      for (const a of arms) {
        const mean = a.pulls ? a.reward / a.pulls : 0;
        const score = mean + Math.sqrt((2 * Math.log(i + 1)) / Math.max(a.pulls, 1));
        if (score > bestScore) { bestScore = score; arm = a; }
      }
    }
    const strategy = arm.name;

    // A fresh variable order each round; Shannon is very sensitive to it.
    const order = Array.from({ length: nIn }, (_, k) => k);
    if (i >= STRATEGIES.length) {
      for (let k = order.length - 1; k > 0; k--) {
        const j = Math.floor(rand() * (k + 1));
        [order[k], order[j]] = [order[j], order[k]];
      }
    }

    let circuit;
    try {
      const { ir, outs } = synthesize(strategy, tables, nIn, rand, order);
      circuit = ir.emit(outs);
    } catch {
      rejected++; arm.pulls++;
      continue;
    }

    // Never trust a candidate: check it against the truth tables, every input.
    if (!matches(circuit, tables, nIn)) { rejected++; arm.pulls++; continue; }

    const C = cost(circuit);
    if (!best || C < best.cost) {
      best = { circuit, cost: C, strategy, seed, iteration: i, ...report(circuit) };
    }

    // Reward in [0,1]: how close this candidate came to the best seen so far.
    arm.pulls++;
    arm.best = Math.min(arm.best, C);
    arm.reward += Math.min(1, best.cost / C);

    const r = report(circuit);
    const entry = { iteration: i, strategy, cost: C, best: best.cost, nand: r.nand, depth: r.depth, area: r.area };
    history.push(entry);
    if (onStep) onStep(entry);
    yield { step: entry, result: { best, history, rejected, arms } };
  }
}

/** Exhaustive check of a circuit against the truth tables it was built from. */
export function matches(circuit, tables, nIn) {
  if (circuit.nIn !== nIn || circuit.nOut !== tables.length) return false;
  const rows = 1 << nIn;
  for (let n = 0; n < rows; n++) {
    const got = evaluate(circuit, bitsOf(n, nIn));
    for (let o = 0; o < tables.length; o++) if (got[o] !== tables[o][n]) return false;
  }
  return true;
}
