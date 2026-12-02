// Turning evidence into a target policy.
//
// The naive approach — override the policy at each input pattern seen often
// enough — cannot work. With 12 features there are 4,096 patterns, traffic is
// sparse, and most patterns are never seen twice. An agent built that way
// corrects only what it has literally already met and never learns the rule
// behind the mistakes.
//
// So we induce RULES. Find conjunctions of features that reliably predict the
// outcome the live policy is getting wrong, in the style of CN2/RIPPER: grow one
// rule greedily by the literal that most improves precision, keep it if it is
// both precise and well supported, remove what it explains, repeat.
//
// One learned rule corrects up to 2^k input patterns at once — including
// patterns that have never been observed. That is the difference between
// memorising and generalising.
import { evaluate, bitsOf } from "./sim.mjs";

const matchesCube = (input, lits) => lits.every(([f, p]) => ((input >> f) & 1) === p);

/* An observation may carry a weight, so the same evidence can arrive either as
 * individual rows or already counted up. Both give identical rules: precision
 * and support are sums, and summing ones is the same as counting them. The
 * browser uses the counted form, which is why the whole dataset fits in 0.8 KB. */
const wOf = r => (r.w === undefined ? 1 : r.w);
const sumW = rs => { let t = 0; for (const r of rs) t += wOf(r); return t; };

/**
 * Learn one conjunction that predicts `target`.
 *
 * Precision alone is the wrong objective. The most precise rule available is
 * usually one the live policy ALREADY implements — the greedy search walked
 * straight into `unverified & mixer`, a flawless block predictor that corrects
 * nothing. So a literal only counts if the rule still covers at least
 * `minHits` of the policy's real mistakes.
 *
 * And one greedy run is not enough. Committing to whichever single literal
 * looks best first made the learner non-monotonic: it found
 * `inf-approval & low-liq`, then lost it again as more evidence arrived and the
 * first step went elsewhere. So we grow from several different starting
 * literals and keep the best finished rule.
 */
function learnOneRule(rows, nIn, target, isMistake, { minSupport, minHits, maxLits, beam = 4 }) {
  const precisionOf = rs => sumW(rs.filter(r => r.label === target)) / (sumW(rs) || 1);
  const correctsOf = rs => sumW(rs.filter(r => r.label === target && isMistake(r)));

  const grow = seed => {
    let lits = seed ? [seed] : [];
    let covered = seed ? rows.filter(r => ((r.input >> seed[0]) & 1) === seed[1]) : rows;
    let precision = precisionOf(covered);

    while (lits.length < maxLits && precision < 0.95) {
      let bestLit = null, bestPrec = precision, bestCorrects = -1, bestRows = null;
      for (let f = 0; f < nIn; f++) {
        if (lits.some(([g]) => g === f)) continue;
        for (const p of [0, 1]) {
          const next = covered.filter(r => ((r.input >> f) & 1) === p);
          if (sumW(next) < minSupport) continue;
          const corrects = correctsOf(next);
          if (corrects < minHits) continue;     // a rule that fixes nothing is not a rule
          const prec = precisionOf(next);
          if (prec > bestPrec + 1e-9 || (Math.abs(prec - bestPrec) < 1e-9 && corrects > bestCorrects)) {
            bestLit = [f, p]; bestPrec = prec; bestCorrects = corrects; bestRows = next;
          }
        }
      }
      if (!bestLit) break;
      lits.push(bestLit); covered = bestRows; precision = bestPrec;
    }

    // Prune. Growth specialises further than the evidence warrants — it found
    // `mixer & outflow & burst & !dormant` where the real pattern is
    // `outflow & burst & !dormant`. Drop any literal the rule does not need.
    let pruned = true;
    while (pruned && lits.length > 1) {
      pruned = false;
      for (let i = 0; i < lits.length; i++) {
        const cand = lits.filter((_, j) => j !== i);
        const rs = rows.filter(r => matchesCube(r.input, cand));
        if (sumW(rs) < minSupport) continue;
        if (precisionOf(rs) >= 0.9 && correctsOf(rs) >= correctsOf(covered)) {
          lits = cand; covered = rs; precision = precisionOf(rs); pruned = true;
          break;
        }
      }
    }

    return { lits, precision, support: sumW(covered),
             hits: sumW(covered.filter(r => r.label === target)), corrects: correctsOf(covered) };
  };

  // Seeds: the literals that cover the most mistakes, plus an unseeded run.
  const seeds = [];
  for (let f = 0; f < nIn; f++) {
    for (const p of [0, 1]) {
      const next = rows.filter(r => ((r.input >> f) & 1) === p);
      if (sumW(next) < minSupport) continue;
      const corrects = correctsOf(next);
      if (corrects >= minHits) seeds.push({ lit: [f, p], corrects });
    }
  }
  seeds.sort((a, b) => b.corrects - a.corrects);

  const candidates = [grow(null), ...seeds.slice(0, beam).map(s => grow(s.lit))]
    .filter(r => r.lits.length);
  if (!candidates.length) return { lits: [], precision: 0, support: 0, hits: 0, corrects: 0 };

  candidates.sort((a, b) => (b.corrects - a.corrects) || (b.precision - a.precision));
  return candidates[0];
}

/**
 * Learn rules that correct the live policy.
 *
 * Precision is always measured over EVERY observation matching the rule, not
 * just the ones the policy got wrong. A rule that catches the blocks but also
 * sweeps up legitimate traffic scores badly, which is what stops the agent
 * trading misses for false blocks.
 */
export function induce(live, store, opts = {}) {
  const {
    minSupport = 12, minPrecision = 0.85, maxLits = 4, maxRules = 6, minHits = 8,
  } = opts;
  const nIn = store.nIn;
  const rows = store.rows;
  const rules = [];

  // One pass over the input space; evaluate() is otherwise called per row per rule.
  const total = 1 << nIn;
  const liveOut = new Uint8Array(total);
  for (let i = 0; i < total; i++) liveOut[i] = evaluate(live, bitsOf(i, nIn))[0];
  const isMistake = r => liveOut[r.input] !== r.label;

  for (const target of [0, 1]) {           // 0 = should block, 1 = should allow
    let pool = rows;
    for (let k = 0; k < maxRules; k++) {
      const wrong = pool.filter(r => r.label === target && liveOut[r.input] !== target);
      if (sumW(wrong) < minHits) break;

      const rule = learnOneRule(pool, nIn, target, isMistake, { minSupport, minHits, maxLits });
      if (!rule.lits.length || rule.precision < minPrecision || rule.corrects < minHits) break;

      rules.push({ ...rule, target });
      const before = pool.length;
      pool = pool.filter(r => !(matchesCube(r.input, rule.lits) && r.label === target));
      if (pool.length === before) break;
    }
  }

  // Apply the rules across the whole input space, on top of current behaviour.
  const table = new Uint8Array(total);
  let changed = 0;
  for (let input = 0; input < total; input++) {
    const current = liveOut[input];
    let v = current;
    for (const r of rules) if (matchesCube(input, r.lits)) v = r.target;
    table[input] = v;
    if (v !== current) changed++;
  }

  return { table, rules, changed, changes: rules };
}

export function describeRule(rule, names) {
  const body = rule.lits.map(([f, p]) => (p ? "" : "!") + (names ? names[f] : "f" + f)).join(" & ");
  return `${body || "(always)"} -> ${rule.target ? "allow" : "block"}`;
}

/** Observations contradicting the live policy that no rule explains yet. */
export function pending(live, store, opts = {}) {
  const { rules } = induce(live, store, opts);
  const nIn = store.nIn;
  return store.rows.filter(r =>
    evaluate(live, bitsOf(r.input, nIn))[0] !== r.label &&
    !rules.some(x => matchesCube(r.input, x.lits))).length;
}
