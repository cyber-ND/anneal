// Evaluation of a tapnet circuit, matching the on-chain semantics exactly.
import { OP } from "./tapnet.mjs";

/**
 * One clock beat. `inputs` is an array of nIn bits, LSB-first (bit i = input i).
 * `state` holds one bit per LATCH, in record order, and starts all zero.
 * Returns the full signal array, the next state, and the output bits.
 */
export function simulate(c, state, inputs) {
  if (c.hasRef) throw new Error("sim: REF (sub-circuit reference) is not supported");
  if (inputs.length !== c.nIn) throw new Error(`sim: expected ${c.nIn} input bits, got ${inputs.length}`);
  if (state.length !== c.nState) throw new Error(`sim: expected ${c.nState} state bits, got ${state.length}`);

  const a = new Uint8Array(c.nSignals);
  a[0] = 0; a[1] = 1;
  for (let i = 0; i < c.nIn; i++) a[2 + i] = inputs[i] ? 1 : 0;

  let li = 0;
  for (const g of c.gates) {
    // A LATCH presents the state as it was at the start of the beat, which is
    // what lets it reference signals produced later in the netlist.
    a[g.firstOut] = g.op === OP.NAND ? 1 - (a[g.w[0]] & a[g.w[1]]) : state[li++];
  }

  const next = [];
  for (const g of c.gates) if (g.op === OP.LATCH) next.push(a[g.w[0]]);

  return { signals: a, nextState: next, outputs: Array.from(a.slice(c.outStart)) };
}

/** Combinational evaluation: no state, one beat. */
export function evaluate(c, inputs) {
  if (c.nState !== 0) throw new Error("sim: circuit has latches; use simulate()");
  return simulate(c, [], inputs).outputs;
}

export const bitsOf = (n, width) => Array.from({ length: width }, (_, i) => (n >> i) & 1);

/** Pack bits LSB-first into bytes, the way the processor's eval() expects them. */
export function packBits(bits) {
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((b, i) => { if (b) out[i >> 3] |= 1 << (i & 7); });
  return out;
}

export function unpackBits(bytes, count) {
  const out = [];
  for (let i = 0; i < count; i++) out.push((bytes[i >> 3] >> (i & 7)) & 1);
  return out;
}

/** Full truth table of a combinational circuit. Refuses anything too large to enumerate. */
export function truthTable(c, maxBits = 22) {
  if (c.nIn > maxBits) throw new Error(`sim: ${c.nIn} inputs is too many to enumerate (limit ${maxBits})`);
  const rows = 1 << c.nIn;
  const table = new Array(rows);
  for (let n = 0; n < rows; n++) table[n] = evaluate(c, bitsOf(n, c.nIn));
  return table;
}
