// tapnet/1 codec — the on-chain netlist format used by TapeOut circuits.
//
// Layout, confirmed against a real circuit (TapeCode-Test1 #1, X Layer) and
// against the on-chain validator's own revert messages:
//
//   0..7    magic  54 41 50 4e 45 54 01 00   ("TAPNET", version 1, flags 0)
//   8..11   nIn    uint32be
//   12..15  nOut   uint32be
//   16..    records, variable length:
//             0x00 NAND  [op][a u24be][b u24be]   7 bytes
//             0x01 LATCH [op][d u24be]            4 bytes
//             0x02 REF   [op][cpu 20][id 8][nIns 1][nOuts 1][ins u24 x nIns]
//
// Signal numbering: 0 is constant 0, 1 is constant 1, inputs occupy 2 .. 2+nIn-1,
// and each gate produces the next signal after that. The circuit's outputs are
// the LAST nOut signals — they are not listed anywhere in the file.
//
// NAND may only reference signals produced strictly before its own output.
// LATCH may reference any signal, including later ones: that is what makes
// sequential circuits possible.

export const OP = { NAND: 0x00, LATCH: 0x01, REF: 0x02 };
export const MAGIC = Uint8Array.from([0x54, 0x41, 0x50, 0x4e, 0x45, 0x54, 0x01, 0x00]);
export const MAX_SIGNALS = 1 << 24;
export const MAX_PINS = 1 << 16;

const u32be = (b, p) => ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
const u24be = (b, p) => (b[p] << 16) | (b[p + 1] << 8) | b[p + 2];

export function decode(input) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b.length <= 16) throw new Error("tapnet: file too short");
  for (let i = 0; i < 8; i++) {
    if (b[i] !== MAGIC[i]) throw new Error("tapnet: bad magic");
  }
  const nIn = u32be(b, 8), nOut = u32be(b, 12);
  return decodeBody(b.subarray(16), nIn, nOut);
}

/**
 * Decode the bare record stream — no magic, no pin counts.
 *
 * This is what the chain itself stores and what tapeout() expects, because
 * nIn and nOut travel as separate arguments. The .tapnet FILE format is this
 * same stream with a 16-byte header bolted on for off-chain storage. Passing a
 * whole file to tapeout() gets you `bad opcode`, since the contract reads the
 * magic's first byte, 0x54, as an instruction.
 */
export function decodeBody(input, nIn, nOut) {
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  // Integer checks first. Every comparison against NaN is false, so
  // `nOut < 1 || nOut > MAX_PINS` waves NaN straight through and the circuit
  // comes out with nSignals = NaN instead of an error.
  if (!Number.isInteger(nIn) || !Number.isInteger(nOut) ||
      nIn < 0 || nIn > MAX_PINS || nOut < 1 || nOut > MAX_PINS) {
    throw new Error(`tapnet: bad pin counts nIn=${nIn} nOut=${nOut}`);
  }

  const gates = [];
  let hasRef = false, p = 0;
  while (p < b.length) {
    const op = b[p++];
    if (op === OP.NAND) {
      if (p + 6 > b.length) throw new Error(`tapnet: truncated NAND at ${p - 1}`);
      gates.push({ op, w: [u24be(b, p), u24be(b, p + 3)] });
      p += 6;
    } else if (op === OP.LATCH) {
      if (p + 3 > b.length) throw new Error(`tapnet: truncated LATCH at ${p - 1}`);
      gates.push({ op, w: [u24be(b, p)] });
      p += 3;
    } else if (op === OP.REF) {
      hasRef = true;
      if (p + 30 > b.length) throw new Error(`tapnet: truncated REF at ${p - 1}`);
      const nIns = b[p + 28], nOuts = b[p + 29];
      const recLen = 30 + 3 * nIns;
      if (p + recLen > b.length) throw new Error(`tapnet: truncated REF inputs at ${p - 1}`);
      const ins = [];
      for (let k = 0; k < nIns; k++) ins.push(u24be(b, p + 30 + 3 * k));
      const hex = (o, n) => Array.from(b.slice(p + o, p + o + n)).map(x => x.toString(16).padStart(2, "0")).join("");
      gates.push({ op, w: ins, ref: { cpu: "0x" + hex(0, 20), id: hex(20, 8), nIns, nOuts } });
      p += recLen;
    } else {
      throw new Error(`tapnet: unknown opcode 0x${op.toString(16).padStart(2, "0")} at ${p - 1}`);
    }
  }

  const c = { nIn, nOut, gates, hasRef };
  index(c);
  return c;
}

/** Assign each gate its output signal and check every reference. Mutates and returns c. */
export function index(c) {
  let nSignals = 2 + c.nIn;
  for (const g of c.gates) nSignals += g.op === OP.REF ? g.ref.nOuts : 1;
  if (nSignals > MAX_SIGNALS) throw new Error("tapnet: more than 2^24 signals");
  if (nSignals - 2 - c.nIn < c.nOut) throw new Error("tapnet: too few gates for the declared outputs");

  let firstOut = 2 + c.nIn;
  for (const g of c.gates) {
    g.firstOut = firstOut;
    firstOut += g.op === OP.REF ? g.ref.nOuts : 1;
    // LATCH may look forward; NAND and REF may not.
    const limit = g.op === OP.LATCH ? nSignals : g.firstOut;
    for (const s of g.w) {
      if (s >= limit) throw new Error(`tapnet: gate referencing signal ${s}, which does not exist yet (output starts at ${g.firstOut})`);
    }
  }

  // Signal id of the first gate. Everything below it is a constant or an input.
  // Anything rendering or drawing a circuit needs this, so the engine owns it.
  c.base = 2 + c.nIn;
  c.nSignals = nSignals;
  c.nNand = c.gates.filter(g => g.op === OP.NAND).length;
  c.nLatch = c.gates.filter(g => g.op === OP.LATCH).length;
  c.nState = c.nLatch;
  c.outStart = nSignals - c.nOut;
  return c;
}

/** The full .tapnet file: 16-byte header followed by the record stream. */
export function encode(c) {
  const body = encodeBody(c);
  const b = new Uint8Array(16 + body.length);
  b.set(MAGIC, 0);
  const put32 = (p, v) => { b[p] = (v >>> 24) & 255; b[p + 1] = (v >>> 16) & 255; b[p + 2] = (v >>> 8) & 255; b[p + 3] = v & 255; };
  put32(8, c.nIn); put32(12, c.nOut);
  b.set(body, 16);
  return b;
}

/** Just the records — this is what goes on chain. */
export function encodeBody(c) {
  index(c);
  let len = 0;
  for (const g of c.gates) {
    len += g.op === OP.NAND ? 7 : g.op === OP.LATCH ? 4 : 30 + 3 * g.ref.nIns;
  }
  const b = new Uint8Array(len);
  const put24 = (p, v) => { b[p] = (v >>> 16) & 255; b[p + 1] = (v >>> 8) & 255; b[p + 2] = v & 255; };

  let p = 0;
  for (const g of c.gates) {
    b[p++] = g.op;
    if (g.op === OP.NAND) { put24(p, g.w[0]); put24(p + 3, g.w[1]); p += 6; }
    else if (g.op === OP.LATCH) { put24(p, g.w[0]); p += 3; }
    else {
      const cpu = g.ref.cpu.replace(/^0x/, "");
      for (let i = 0; i < 20; i++) b[p + i] = parseInt(cpu.slice(i * 2, i * 2 + 2), 16);
      for (let i = 0; i < 8; i++) b[p + 20 + i] = parseInt(g.ref.id.slice(i * 2, i * 2 + 2), 16);
      b[p + 28] = g.ref.nIns; b[p + 29] = g.ref.nOuts;
      for (let k = 0; k < g.ref.nIns; k++) put24(p + 30 + 3 * k, g.w[k]);
      p += 30 + 3 * g.ref.nIns;
    }
  }
  return b;
}

/**
 * A circuit as readable lines, one per gate.
 *
 * This lived in the page until it silently broke: it depended on a field the
 * decoder used to set, and when the page switched to this engine every operand
 * rendered as "step NaN". Keeping it here means the audit can check it.
 */
export function netlistLines(c, names) {
  index(c);
  const nameOf = s => {
    if (s < 2) return String(s);                       // constants
    if (s < c.base) return names && names[s - 2] !== undefined ? names[s - 2] : "input " + (s - 2);
    return "step " + (s - c.base);
  };
  return c.gates.map((g, i) => {
    const op = g.op === OP.NAND ? "NAND" : g.op === OP.LATCH ? "LATCH" : "REF";
    return `step ${i} = ${op}(${g.w.map(nameOf).join(", ")})`;
  });
}

/* ---- builder: write circuits without hand-counting signal numbers ---- */
export class Builder {
  constructor(nIn) { this.nIn = nIn; this.gates = []; this.ZERO = 0; this.ONE = 1; }
  input(i) {
    if (i < 0 || i >= this.nIn) throw new Error(`input ${i} out of range`);
    return 2 + i;
  }
  nand(a, b) { this.gates.push({ op: OP.NAND, w: [a, b] }); return 2 + this.nIn + this.gates.length - 1; }
  latch(d) { this.gates.push({ op: OP.LATCH, w: [d] }); return 2 + this.nIn + this.gates.length - 1; }
  not(a) { return this.nand(a, a); }
  and(a, b) { return this.not(this.nand(a, b)); }
  or(a, b) { return this.nand(this.not(a), this.not(b)); }
  xor(a, b) { const n = this.nand(a, b); return this.nand(this.nand(a, n), this.nand(b, n)); }
  /**
   * Outputs must be the LAST nOut signals, in order. A buffer is two NANDs
   * (NAND(s,s) inverts), so emit every inverter first and every second stage
   * after — interleaving them would leave earlier outputs stranded mid-netlist.
   */
  build(outs) {
    const inv = outs.map(s => this.not(s));
    for (const s of inv) this.not(s);
    return index({ nIn: this.nIn, nOut: outs.length, gates: this.gates, hasRef: false });
  }
}
