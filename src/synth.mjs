// Synthesis strategies: different shapes of circuit for the same function.
//
// They exist to disagree. Two-level SOP is wide and shallow; Shannon
// decomposition is narrow and deep. Because cost is area times depth CUBED, the
// shallow one usually wins by a wide margin — but not always, and the search
// finds out rather than assuming.
import { IR } from "./ir.mjs";
import { cover, literalsOf, complement } from "./boolean.mjs";

/** Pack a truth table into a compact string key. Sixteen bits per character,
 *  and no Buffer: this module has to run unchanged in the browser, because the
 *  UI is served from DeWEB with no server behind it. */
function tableKey(tbl) {
  let s = "";
  for (let i = 0; i < tbl.length; i += 16) {
    let v = 0;
    for (let j = 0; j < 16 && i + j < tbl.length; j++) if (tbl[i + j]) v |= 1 << j;
    s += String.fromCharCode(v);
  }
  return s;
}

/** Literal signal, with inverters shared through hash-consing. */
const lit = (ir, [v, pol]) => (pol ? ir.input(v) : ir.not(ir.input(v)));

/**
 * Two-level NAND-NAND, the classic SOP mapping.
 *
 * nandN(lits) gives NOT(product) directly, and nandN over those gives
 * NOT(AND of NOT products) = OR of products = f. The inverters that a naive
 * AND-then-OR mapping would need all cancel out.
 */
export function sop(ir, table, nIn, rand) {
  const { cubes, constant } = cover(table, nIn, rand);
  if (constant === 0) return ir.ZERO;
  if (constant === 1) return ir.ONE;
  const terms = cubes.map(c => {
    const lits = literalsOf(c, nIn).map(l => lit(ir, l));
    return lits.length === 0 ? ir.ONE : ir.nandN(lits);
  });
  return ir.nandN(terms);
}

/** Cover the complement instead, then invert. Much cheaper when f is mostly true. */
export function sopComplement(ir, table, nIn, rand) {
  return ir.not(sop(ir, complement(table), nIn, rand));
}

/**
 * Shannon decomposition, memoised on the sub-function. Equivalent to building a
 * BDD and mapping each node to a multiplexer; shares aggressively but the
 * critical path grows with the number of variables.
 */
export function shannon(ir, table, nIn, order) {
  const memo = new Map();

  const rec = (tbl, depth) => {
    const key = depth + ":" + tableKey(tbl);
    const hit = memo.get(key);
    if (hit !== undefined) return hit;

    let all0 = true, all1 = true;
    for (const v of tbl) { if (v) all0 = false; else all1 = false; }
    if (all0) return ir.ZERO;
    if (all1) return ir.ONE;

    // reindex() put order[depth] in the top bit at this level, so the two
    // cofactors are simply the lower and upper halves of the table.
    const half = tbl.length >> 1;
    const a = rec(tbl.subarray(0, half), depth + 1);
    const b = rec(tbl.subarray(half), depth + 1);
    const out = a === b ? a : ir.mux(ir.input(order[depth]), a, b);
    memo.set(key, out);
    return out;
  };

  // rec() indexes cofactors positionally, so it needs variables in a fixed order.
  return rec(reindex(table, nIn, order), 0);
}

/** Re-pack a truth table so that `order[0]` is the most significant variable. */
function reindex(table, nIn, order) {
  const out = new Uint8Array(table.length);
  for (let n = 0; n < table.length; n++) {
    let m = 0;
    for (let k = 0; k < nIn; k++) if ((n >> (nIn - 1 - k)) & 1) m |= 1 << order[k];
    out[n] = table[m];
  }
  return out;
}

export const SHAPES = ["sop", "sop-complement", "shannon"];
// Each shape is tried both ways of folding wide terms; the balanced fold is
// usually but not always better, so the search decides per function.
export const STRATEGIES = SHAPES.flatMap(s => [s, s + "+balanced"]);

export function synthesize(name, tables, nIn, rand, order) {
  const balanced = name.endsWith("+balanced");
  const strategy = balanced ? name.slice(0, -"+balanced".length) : name;
  const ir = new IR(nIn, { balanced });
  const outs = tables.map(t => {
    if (strategy === "sop") return sop(ir, t, nIn, rand);
    if (strategy === "sop-complement") return sopComplement(ir, t, nIn, rand);
    return shannon(ir, t, nIn, order);
  });
  return { ir, outs };
}
