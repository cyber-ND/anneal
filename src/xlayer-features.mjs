// Turning real X Layer transactions into the 12 boolean features a circuit sees.
//
// Two rules govern everything here.
//
// 1. Nothing from the future. Features are computed from the running counters as
//    they stood BEFORE the transaction, then the counters are updated. A feature
//    like "this contract has reverted before" is legitimate and deployable; the
//    same feature computed over the whole file would be leakage and would make
//    the results meaningless.
//
// 2. Nothing from the receipt. Gas used, status and logs only exist after the
//    transaction runs. The agent decides beforehand, so it never sees them.

export const FEATURES = [
  "to-contract",      //  0  destination has code
  "value-zero",       //  1  no native value attached
  "calldata-empty",   //  2  a plain transfer
  "calldata-big",     //  3  over 256 bytes of calldata
  "gas-high",         //  4  gas limit over 300k
  "gas-low",          //  5  gas limit under 50k
  "sender-new",       //  6  nonce under 5
  "target-unseen",    //  7  destination never seen before
  "target-failed",    //  8  destination has reverted at least once
  "target-flaky",     //  9  destination's prior revert rate over 10%
  "sender-failed",    // 10  sender has reverted at least once
  "selector-flaky",   // 11  this function selector's prior revert rate over 10%
];

export const N_FEATURES = FEATURES.length;

/**
 * Stream rows in chain order into { input, label, row } observations.
 * label: 1 = allow (the transaction succeeded), 0 = block (it reverted).
 */
/**
 * A running view of history, kept across calls.
 *
 * The one-shot `extract` below builds a fresh one per call, which is right for
 * a fixture processed in a single pass. A live agent sees traffic in batches
 * minutes apart and must NOT forget what it learned about an address between
 * them, so it holds an Extractor open for its whole life and pushes each batch
 * through it. Same arithmetic either way; only the lifetime differs.
 */
export class Extractor {
  constructor({ minHistory = 5, flakyRate = 0.10 } = {}) {
    this.minHistory = minHistory;
    this.flakyRate = flakyRate;
    this.target = new Map();   // address -> { n, bad }
    this.sender = new Map();   // address -> { n, bad }
    this.selector = new Map(); // 4-byte -> { n, bad }
  }

  /** Stream rows in chain order into { input, label, row } observations. */
  push(rows) {
    const out = [];
    for (const r of rows) {
      const t = this.target.get(r.to) || { n: 0, bad: 0 };
      const s = this.sender.get(r.from) || { n: 0, bad: 0 };
      const f = this.selector.get(r.sel) || { n: 0, bad: 0 };

      // --- everything below is state BEFORE this transaction ---
      const bits = [
        r.code === 1,
        !r.value || r.value === "0x0",
        r.inputLen === 0,
        r.inputLen > 256,
        r.gas > 300000,
        r.gas < 50000,
        r.nonce < 5,
        t.n === 0,
        t.bad > 0,
        t.n >= this.minHistory && t.bad / t.n > this.flakyRate,
        s.bad > 0,
        r.sel !== "" && f.n >= this.minHistory && f.bad / f.n > this.flakyRate,
      ];

      let input = 0;
      bits.forEach((b, i) => { if (b) input |= 1 << i; });
      out.push({ input, label: r.ok ? 1 : 0, row: r });

      // --- now, and only now, fold this transaction into history ---
      const bad = r.ok ? 0 : 1;
      this.target.set(r.to, { n: t.n + 1, bad: t.bad + bad });
      this.sender.set(r.from, { n: s.n + 1, bad: s.bad + bad });
      if (r.sel) this.selector.set(r.sel, { n: f.n + 1, bad: f.bad + bad });
    }
    return out;
  }

  /** Everything the counters hold, so a restarted agent resumes rather than
   *  forgetting every address it has ever seen. */
  toJSON() {
    const pack = m => Object.fromEntries(m);
    return { minHistory: this.minHistory, flakyRate: this.flakyRate, target: pack(this.target), sender: pack(this.sender), selector: pack(this.selector) };
  }

  static fromJSON(j) {
    const e = new Extractor({ minHistory: j.minHistory, flakyRate: j.flakyRate });
    e.target = new Map(Object.entries(j.target || {}));
    e.sender = new Map(Object.entries(j.sender || {}));
    e.selector = new Map(Object.entries(j.selector || {}));
    return e;
  }
}

/**
 * Stream rows in chain order into { input, label, row } observations.
 * label: 1 = allow (the transaction succeeded), 0 = block (it reverted).
 */
export function extract(rows, opts = {}) {
  return new Extractor(opts).push(rows);
}

/**
 * What the policy is actually worth, per 1,000 transactions.
 *
 * Reverts are ~1% of traffic, so accuracy is a useless objective here: refusing
 * to ever block already scores 99%. What matters is catching wasted transactions
 * without standing in the way of real ones, and those are not equally important.
 * Blocking a legitimate transaction is treated as `penalty` times worse than
 * letting a revert through — an explicit product judgement, not a free parameter
 * discovered after the fact.
 */
export function netBenefit(score, penalty = 5) {
  const caught = (score.negatives ?? 0) - score.misses;
  return ((caught - penalty * score.falseBlocks) / (score.n || 1)) * 1000;
}
