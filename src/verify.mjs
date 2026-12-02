// Exhaustive verification.
//
// A policy over k boolean features has only 2^k possible inputs. For the sizes
// this agent works at that is small enough to check EVERY one, so a circuit is
// never claimed correct — it is proven, over the whole input space, and the
// count of inputs checked is reported alongside the result.
import { evaluate, bitsOf } from "./sim.mjs";

/** Check a circuit against a reference function over all 2^nIn inputs.
 *  `fn(bits) -> array of output bits`. Stops at `maxCounterexamples`. */
export function proveEquivalent(c, fn, { maxBits = 22, maxCounterexamples = 8 } = {}) {
  if (c.nIn > maxBits) throw new Error(`verify: ${c.nIn} inputs exceeds the exhaustive limit of ${maxBits}`);
  const total = 1 << c.nIn;
  const counterexamples = [];

  for (let n = 0; n < total; n++) {
    const bits = bitsOf(n, c.nIn);
    const got = evaluate(c, bits);
    const want = fn(bits);
    if (want.length !== got.length) throw new Error(`verify: reference returned ${want.length} outputs, circuit has ${got.length}`);
    for (let i = 0; i < got.length; i++) {
      if ((got[i] | 0) !== (want[i] ? 1 : 0)) {
        if (counterexamples.length < maxCounterexamples) counterexamples.push({ input: n, bits, got, want });
        break;
      }
    }
  }

  return { ok: counterexamples.length === 0, checked: total, total, counterexamples };
}

/** Prove two circuits compute the same function. Used to confirm an optimisation
 *  preserved behaviour before anything is taped out. */
export function proveSame(a, b, opts = {}) {
  if (a.nIn !== b.nIn || a.nOut !== b.nOut) {
    return { ok: false, checked: 0, total: 0, counterexamples: [{ reason: `shape differs: ${a.nIn}x${a.nOut} vs ${b.nIn}x${b.nOut}` }] };
  }
  return proveEquivalent(a, bits => evaluate(b, bits), opts);
}
