// ANNEAL: the loop.
//
//   decide -> observe -> induce -> synthesise & prove -> decide to spend -> tape out
//
// The agent holds a live circuit, watches how its decisions turn out, and when
// the evidence justifies it, builds a provably better successor and replaces
// itself. Each generation is kept, so the lineage is auditable.
import { EvidenceStore } from "./evidence.mjs";
import { induce, pending } from "./induce.mjs";
import { search, matches } from "./search.mjs";
import { cost, report } from "./cost.mjs";
import { encodeBody } from "./tapnet.mjs";
import { evaluate, bitsOf } from "./sim.mjs";

export const DEFAULTS = {
  minSupport: 12,       // observations a candidate rule must match
  minPrecision: 0.85,   // of those, the fraction that must agree with the rule
  minHits: 8,           // mistakes a rule must actually correct to be worth keeping
  maxLits: 4,           // features per rule, so rules stay readable
  maxRules: 6,
  minEvidence: 200,     // nothing is proposed before this much traffic is seen
  // What "better" means. Accuracy by default; a domain with a 1% base rate needs
  // its own objective, because refusing to ever block already scores 99%.
  utility: s => s.accuracy,
  utilityName: "accuracy",
  minUtilityGain: 0.015, // 1.5 points of accuracy, or...
  persistence: 3,       // proposals a rule must survive before its bar is halved
  costGainIfTied: 0.25, // ...a 25% cheaper circuit at no loss of accuracy
  // A successor that is more expensive to run on chain must earn the increase.
  // At 2, a circuit costing twice the incumbent needs three times the utility
  // gain. Without this the lineage drifts upward on C forever: every proposal
  // is a little bigger, each clears the flat bar, and the agent pays to get
  // slower. C is the protocol's own metric, so this is the cost it is charged.
  costRegressionPenalty: 2,
  iterations: 48,
  feeOKB: 0.0013,
};

export class Anneal {
  constructor(circuit, nIn, opts = {}) {
    this.opts = { ...DEFAULTS, ...opts };
    this.nIn = nIn;
    this.store = new EvidenceStore(nIn);
    this.generations = [{
      index: 1, circuit, ...report(circuit), reason: "initial deployment",
      bytes: encodeBody(circuit).length, spentOKB: 0,
    }];
    this.log = [];
    this.seenRules = new Map(); // rule signature -> consecutive proposals containing it
  }

  get live() { return this.generations[this.generations.length - 1].circuit; }
  get generation() { return this.generations.length; }

  /** The decision itself: a free, deterministic read of the live circuit. */
  decide(input) { return evaluate(this.live, bitsOf(input, this.nIn))[0]; }

  observe(input, label, t) { this.store.add(input, label, t); return this; }

  /** Has the evidence produced a rule worth acting on? */
  shouldPropose() {
    if (this.store.size < this.opts.minEvidence) return { ready: false, rules: [], changed: 0 };
    const { rules, changed } = induce(this.live, this.store, this.opts);
    return { ready: rules.length > 0 && changed > 0, rules, changed };
  }

  /**
   * Build a successor. Returns null when evidence mandates no change.
   * The candidate is proven against the induced target over the entire input
   * space before it is scored — an unproven circuit is never a candidate.
   */
  propose({ scoreOn } = {}) {
    const { table, rules, changed } = induce(this.live, this.store, this.opts);
    if (!rules.length || !changed) return null;

    const { best, arms } = search([table], this.nIn, { iterations: this.opts.iterations, seed: this.generation * 101 });
    if (!matches(best.circuit, [table], this.nIn)) return null; // belt and braces

    // A rule that keeps reappearing as evidence accumulates is a real pattern,
    // not a fluke of one batch. Track how long each has persisted.
    for (const r of rules) {
      const key = r.target + ":" + r.lits.map(([f, p]) => f + "" + p).sort().join(",");
      this.seenRules.set(key, (this.seenRules.get(key) || 0) + 1);
      r.persisted = this.seenRules.get(key);
    }

    const rows = scoreOn || this.store.rows;
    const before = this.store.score(this.live, rows);
    const after = this.store.score(best.circuit, rows);

    return {
      circuit: best.circuit,
      rules, changed, arms,
      strategy: best.strategy,
      ...report(best.circuit),
      bytes: encodeBody(best.circuit).length,
      proof: { inputs: 1 << this.nIn, ok: true },
      before, after,
      utilityBefore: this.opts.utility(before),
      utilityAfter: this.opts.utility(after),
      accuracyGain: after.accuracy - before.accuracy,
      utilityGain: this.opts.utility(after) - this.opts.utility(before),
      costGain: 1 - cost(best.circuit) / cost(this.live),
    };
  }

  /**
   * Is this worth 0.0013 OKB, irreversibly?
   *
   * The fee is tiny next to a stream of decisions, so the point of this gate is
   * not affordability — it is refusing to spend on noise. A successor must
   * either decide meaningfully better, or decide equally well for meaningfully
   * less. Anything short of that, the agent holds.
   */
  judge(p) {
    if (!p) return { promote: false, reason: "evidence mandates no change" };

    // A rule the evidence keeps re-deriving has earned a lower bar: persistence
    // is itself evidence that the gain is real and not batch noise.
    const persisted = Math.max(0, ...p.rules.map(r => r.persisted || 0));
    const base = persisted >= this.opts.persistence ? this.opts.minUtilityGain / 2 : this.opts.minUtilityGain;

    // costGain is `1 - new/old`, so a negative value means the successor costs
    // MORE to run. Raise the bar in proportion — but CAP it. The fraction is
    // unbounded upward: growing from the 2-gate seed (C=16) to a real policy
    // (C=3,024) reads as 18,800% more expensive, and an uncapped penalty makes
    // the first useful generation unreachable, which is exactly what happened
    // the first time this guard was written. Capped at 1, a circuit at or above
    // twice the incumbent's cost needs three times the utility gain.
    const grew = Math.min(1, Math.max(0, -p.costGain));
    const bar = base * (1 + grew * this.opts.costRegressionPenalty);
    const show = x => (this.opts.utilityName === "accuracy" ? (x * 100).toFixed(1) + " points" : x.toFixed(2));
    const g = p.utilityGain;

    if (g >= bar) {
      const note = bar < this.opts.minUtilityGain ? `, rule held for ${persisted} proposals` : "";
      return { promote: true, reason: `${this.opts.utilityName} +${show(g)}${note}` };
    }
    if (g >= 0 && p.costGain >= this.opts.costGainIfTied) {
      // "no measurable loss", not "same decisions". These circuits are NOT
      // equivalent: they are tied on the evidence seen so far and one is
      // cheaper. Over the whole dataset generation 2 and 3 disagree on 448 of
      // 4,096 input patterns. The gate is right; the old wording was not.
      return { promote: true, reason: `no measurable loss of ${this.opts.utilityName}, ${(p.costGain * 100).toFixed(0)}% cheaper circuit` };
    }
    if (g < 0) {
      return { promote: false, reason: `would lose ${show(-g)} of ${this.opts.utilityName}` };
    }
    const why = grew > 0
      ? `+${show(g)} is below the ${show(bar)} bar, raised because the successor costs ${(grew * 100).toFixed(0)}% more to run`
      : `+${show(g)} is below the ${show(bar)} bar`;
    return { promote: false, reason: why };
  }

  /** Accept a successor: this is the irreversible step, and the only one that spends. */
  promote(p, verdict) {
    this.generations.push({
      index: this.generation + 1,
      circuit: p.circuit,
      ...report(p.circuit),
      bytes: p.bytes,
      strategy: p.strategy,
      reason: verdict.reason,
      corrections: p.rules.length,
      accuracy: p.after.accuracy,
      utility: p.utilityAfter,
      spentOKB: this.opts.feeOKB,
    });
    return this.generations[this.generations.length - 1];
  }

  /** One full cycle over a batch of observations, scored before it learns from them. */
  tick(batch) {
    // Prequential: score the live circuit on data it has not seen, then learn.
    const liveScore = this.store.score(this.live, batch);
    for (const o of batch) this.observe(o.input, o.label, o.t);

    const entry = {
      batch: this.log.length + 1, seen: this.store.size, generation: this.generation,
      live: liveScore, pendingEvidence: pending(this.live, this.store, this.opts),
      action: "hold", detail: "",
    };

    const { ready, rules } = this.shouldPropose();
    if (!ready) {
      entry.detail = this.store.size < this.opts.minEvidence
        ? `gathering evidence (${this.store.size}/${this.opts.minEvidence})`
        : "no rule meets the evidence bar";
      this.log.push(entry);
      return entry;
    }

    const p = this.propose();
    const verdict = this.judge(p);
    entry.proposal = p && { cost: p.cost, nand: p.nand, depth: p.depth, accuracyGain: p.accuracyGain, bytes: p.bytes, rules: p.rules };
    entry.action = verdict.promote ? "tape out" : "hold";
    entry.detail = verdict.reason;

    if (verdict.promote) entry.promoted = this.promote(p, verdict);
    this.log.push(entry);
    return entry;
  }

  get spentOKB() { return this.generations.reduce((a, g) => a + g.spentOKB, 0); }
}
