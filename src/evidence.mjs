// What the agent has actually seen.
//
// One observation is: these features came in, and this turned out to be the
// right answer. The decision the live circuit made is not stored — it is
// recomputed by running the circuit, so evidence stays true regardless of which
// generation is live when you read it back.
import { evaluate, bitsOf } from "./sim.mjs";

export class EvidenceStore {
  constructor(nIn) {
    this.nIn = nIn;
    this.rows = [];                 // { input, label, t }
    this.byInput = new Map();       // input -> { n, ones }
  }

  add(input, label, t = Date.now()) {
    this.rows.push({ input, label, t });
    const s = this.byInput.get(input) || { n: 0, ones: 0 };
    s.n++; if (label) s.ones++;
    this.byInput.set(input, s);
    return this;
  }

  get size() { return this.rows.length; }

  /** Observations for one input pattern, and how consistent they are. */
  at(input) {
    const s = this.byInput.get(input);
    if (!s) return null;
    const majority = s.ones * 2 >= s.n ? 1 : 0;
    const agreement = Math.max(s.ones, s.n - s.ones) / s.n;
    return { ...s, majority, agreement };
  }

  /**
   * Score a circuit against a set of rows.
   *
   * `misses` are the dangerous direction — the circuit allowed something that
   * should have been blocked. `falseBlocks` are the expensive direction. They
   * are counted separately because they are not interchangeable to a user.
   */
  score(circuit, rows = this.rows) {
    let correct = 0, misses = 0, falseBlocks = 0, negatives = 0, total = 0;
    for (const r of rows) {
      const w = r.w === undefined ? 1 : r.w;   // evidence may arrive already counted up
      total += w;
      if (r.label === 0) negatives += w;
      const got = evaluate(circuit, bitsOf(r.input, this.nIn))[0];
      if (got === r.label) correct += w;
      else if (got === 1) misses += w;   // allowed, should have blocked
      else falseBlocks += w;             // blocked, should have allowed
    }
    const n = total || 1;
    return {
      n: total, correct, misses, falseBlocks,
      negatives, positives: total - negatives,
      accuracy: correct / n, missRate: misses / n, falseBlockRate: falseBlocks / n,
      caught: negatives - misses,
      recall: negatives ? (negatives - misses) / negatives : 1,
    };
  }

  /** Rows the live circuit gets wrong — the raw material for a proposal. */
  disagreements(circuit) {
    return this.rows.filter(r => evaluate(circuit, bitsOf(r.input, this.nIn))[0] !== r.label);
  }

  toJSONL() { return this.rows.map(r => JSON.stringify(r)).join("\n"); }

  static fromJSONL(nIn, text) {
    const s = new EvidenceStore(nIn);
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      const r = JSON.parse(line);
      s.add(r.input, r.label, r.t);
    }
    return s;
  }
}
