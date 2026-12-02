// The protocol's own cost metric, from tapeout.net/pod:
//
//   Area     A = g + lambda*s      lambda = 6   (a LATCH occupies six NAND areas)
//   Cost     C = A * max(d,1)^beta beta   = 3   (depth is cubic)
//   Quality  q = clamp(C_ref / C, 1/Q, Q)  Q    = 4
//
// Depth is cubic and area only linear, so shaving one level off the critical
// path is worth far more than removing a handful of gates. Every search in this
// project optimises C, never gate count alone.
//
// One honest ambiguity: the published text reads "g = recursive component
// count; s = recursive LATCH count", which leaves open whether g already counts
// latches (making a latch cost 1+6=7) or excludes them (cost 6). We take the
// second reading, so lambda is exactly the stated area ratio. It makes no
// difference to purely combinational policies, where s = 0. Resolve it against
// the PodLens contract on BNB before relying on it for a sequential design.
import { OP } from "./tapnet.mjs";

export const LAMBDA = 6, BETA = 3, Q = 4;

/** Depth of every signal. Inputs and constants are 0; a LATCH output resets to 0,
 *  which is what cuts sequential feedback paths. */
export function depths(c) {
  const producer = new Int32Array(c.nSignals).fill(-1);
  c.gates.forEach((g, gi) => {
    const n = g.op === OP.REF ? g.ref.nOuts : 1;
    for (let k = 0; k < n; k++) producer[g.firstOut + k] = gi;
  });

  const d = new Int32Array(c.nSignals);
  for (let s = 0; s < c.nSignals; s++) {
    const gi = producer[s];
    if (gi < 0) continue;
    const g = c.gates[gi];
    if (g.op === OP.LATCH) { d[s] = 0; continue; }
    let m = 0;
    for (const inp of g.w) if (d[inp] + 1 > m) m = d[inp] + 1;
    d[s] = m;
  }
  return d;
}

export const criticalDepth = c => { const d = depths(c); let m = 0; for (const x of d) if (x > m) m = x; return m; };
export const area = c => c.nNand + LAMBDA * c.nLatch;

export function cost(c) {
  const d = criticalDepth(c);
  return area(c) * Math.pow(Math.max(d, 1), BETA);
}

export const quality = (C, Cref) => Math.min(Q, Math.max(1 / Q, Cref / C));

export function report(c) {
  const d = criticalDepth(c);
  return { nand: c.nNand, latch: c.nLatch, area: area(c), depth: d, cost: cost(c), signals: c.nSignals };
}
