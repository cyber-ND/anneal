// Circuit IR: a hash-consed NAND graph that rewrites itself as it is built,
// plus the emitter that turns it into a tapnet circuit.
//
// Everything is built from one primitive, nand(a,b). Identical sub-expressions
// collapse to the same node automatically, so logic shared between outputs is
// shared in the netlist without a separate common-subexpression pass.
import { OP, index } from "./tapnet.mjs";

export class IR {
  /** `balanced` combines operands shallowest-first (Huffman style) instead of
   *  splitting a list down the middle. When operands arrive at different depths
   *  — which they always do — it shortens the critical path for free. */
  constructor(nIn, { balanced = false } = {}) {
    this.nIn = nIn;
    this.base = 2 + nIn;      // signal id of the first gate
    this.nodes = [];          // each { a, b }
    this.memo = new Map();
    this.balanced = balanced;
    this.depth = [];          // depth of each node, kept in step with nodes
  }

  /** Depth of a signal: constants and inputs sit at 0. */
  depthOf(id) { return id < this.base ? 0 : this.depth[id - this.base]; }

  get ZERO() { return 0; }
  get ONE() { return 1; }
  input(i) {
    if (i < 0 || i >= this.nIn) throw new Error(`ir: input ${i} out of range`);
    return 2 + i;
  }
  nodeOf(id) { return id >= this.base ? this.nodes[id - this.base] : null; }
  isNot(id) { const n = this.nodeOf(id); return n && n.a === n.b ? n.a : null; }

  /** The only constructor. Folds constants and cancels double negation on the way in. */
  nand(a, b) {
    if (a > b) { const t = a; a = b; b = t; }

    if (a === 0) return 1;                 // nand(0, x) = 1
    if (a === 1 && b === 1) return 0;      // nand(1, 1) = 0
    if (a === 1) return this.not(b);       // nand(1, x) = not x

    // nand(x, not x) = 1
    if (this.isNot(b) === a || this.isNot(a) === b) return 1;

    // not(not x) = x
    if (a === b) {
      const inner = this.isNot(a);
      if (inner !== null) return inner;
    }

    const key = a + "," + b;
    const hit = this.memo.get(key);
    if (hit !== undefined) return hit;

    const id = this.base + this.nodes.length;
    this.nodes.push({ a, b });
    this.depth.push(Math.max(this.depthOf(a), this.depthOf(b)) + 1);
    this.memo.set(key, id);
    return id;
  }

  not(a) { return this.nand(a, a); }
  and(a, b) { return this.not(this.nand(a, b)); }
  or(a, b) { return this.nand(this.not(a), this.not(b)); }
  xor(a, b) { const n = this.nand(a, b); return this.nand(this.nand(a, n), this.nand(b, n)); }

  /** Reduce a list to one signal with `op`, combining the two shallowest first.
   *  Depth is cubic in the cost metric, so how a wide term is folded matters. */
  reduce(list, op) {
    const pool = list.slice();
    while (pool.length > 1) {
      pool.sort((x, y) => this.depthOf(x) - this.depthOf(y));
      pool.push(op(pool.shift(), pool.shift()));
    }
    return pool[0];
  }

  /** NAND of many inputs = not(and of all). The final NAND is kept as a NAND so
   *  the inverter a naive AND-then-invert mapping would add disappears. */
  nandN(list) {
    if (list.length === 0) return 0;
    if (list.length === 1) return this.not(list[0]);
    if (list.length === 2) return this.nand(list[0], list[1]);
    if (this.balanced) {
      const pool = list.slice();
      while (pool.length > 2) {
        pool.sort((x, y) => this.depthOf(x) - this.depthOf(y));
        pool.push(this.and(pool.shift(), pool.shift()));
      }
      return this.nand(pool[0], pool[1]);
    }
    const mid = list.length >> 1;
    return this.nand(this.andN(list.slice(0, mid)), this.andN(list.slice(mid)));
  }

  andN(list) {
    if (list.length === 0) return 1;
    if (list.length === 1) return list[0];
    if (list.length === 2) return this.and(list[0], list[1]);
    if (this.balanced) return this.reduce(list, (a, b) => this.and(a, b));
    const mid = list.length >> 1;
    return this.and(this.andN(list.slice(0, mid)), this.andN(list.slice(mid)));
  }

  orN(list) {
    if (list.length === 0) return 0;
    if (list.length === 1) return list[0];
    return this.not(this.andN(list.map(x => this.not(x))));
  }

  /** 2-to-1 multiplexer: s ? b : a. Three NANDs, two levels. */
  mux(s, a, b) { return this.nand(this.nand(this.not(s), a), this.nand(s, b)); }

  /**
   * Emit a tapnet circuit computing `outs`.
   *
   * The format requires the outputs to be the LAST nOut signals, in order. A node
   * can only take one of those slots if nothing else consumes it and it appears
   * once; anything else needs a buffer, which is two NANDs because NAND(s,s)
   * inverts. Both buffer stages are kept apart — every first stage before every
   * second — or earlier outputs get stranded mid-netlist.
   */
  emit(outs) {
    const reach = new Set();
    const stack = [...outs];
    while (stack.length) {
      const s = stack.pop();
      if (s < this.base || reach.has(s)) continue;
      reach.add(s);
      const n = this.nodeOf(s);
      stack.push(n.a, n.b);
    }

    const consumers = new Map();
    for (const s of reach) {
      const n = this.nodeOf(s);
      for (const x of [n.a, n.b]) if (x >= this.base) consumers.set(x, (consumers.get(x) || 0) + 1);
    }
    const outCount = new Map();
    for (const s of outs) outCount.set(s, (outCount.get(s) || 0) + 1);

    // Which outputs can occupy a final slot directly, with no buffer.
    const held = new Map();
    outs.forEach((s, i) => {
      if (s >= this.base && !consumers.get(s) && outCount.get(s) === 1) held.set(s, i);
    });

    // Topological order of everything that must exist before the final slots.
    const order = [];
    const mark = new Set();
    const visit = root => {
      const todo = [[root, false]];
      while (todo.length) {
        const [s, done] = todo.pop();
        if (s < this.base) continue;
        if (done) { if (!mark.has(s)) { mark.add(s); order.push(s); } continue; }
        if (mark.has(s)) continue;
        const n = this.nodeOf(s);
        todo.push([s, true], [n.a, false], [n.b, false]);
      }
    };
    for (const s of reach) if (!held.has(s)) visit(s);

    const gates = [];
    const map = new Map();
    const sig = s => (s < this.base ? s : map.get(s));
    const push = (a, b) => { gates.push({ op: OP.NAND, w: [a, b] }); return this.base + gates.length - 1; };

    for (const s of order) {
      if (held.has(s)) continue;
      const n = this.nodeOf(s);
      map.set(s, push(sig(n.a), sig(n.b)));
    }

    // Stage one of every buffer, before any final slot is written.
    const firstStage = new Map();
    outs.forEach((s, i) => {
      if (held.get(s) === i) return;
      const m = sig(s);
      firstStage.set(i, push(m, m));
    });

    // The final nOut gates, one per output, in order.
    outs.forEach((s, i) => {
      if (held.get(s) === i) {
        const n = this.nodeOf(s);
        map.set(s, push(sig(n.a), sig(n.b)));
      } else {
        const inv = firstStage.get(i);
        push(inv, inv);
      }
    });

    return index({ nIn: this.nIn, nOut: outs.length, gates, hasRef: false });
  }
}

/** Deterministic PRNG, so a promising search can be replayed exactly. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
