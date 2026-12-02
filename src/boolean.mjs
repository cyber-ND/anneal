// Truth tables and two-level covers.
//
// Finding a minimal sum-of-products exactly (Quine-McCluskey plus Petrick) blows
// up fast. We use Espresso's idea instead: take an uncovered minterm, expand it
// greedily into a prime implicant, repeat. Expansion order is randomised, so
// different seeds give genuinely different covers — which is what gives the
// search something to explore rather than one deterministic answer.

/** Build a truth table (Uint8Array of 2^nIn entries) from a predicate on bits. */
export function tableFrom(nIn, fn) {
  const t = new Uint8Array(1 << nIn);
  for (let n = 0; n < t.length; n++) {
    const bits = [];
    for (let i = 0; i < nIn; i++) bits.push((n >> i) & 1);
    t[n] = fn(bits, n) ? 1 : 0;
  }
  return t;
}

export const complement = t => t.map(v => (v ? 0 : 1));
export const onsetOf = t => { const m = []; for (let i = 0; i < t.length; i++) if (t[i]) m.push(i); return m; };

/**
 * A cube is { bits, mask }: mask bit set means "this variable is don't-care".
 * A minterm m is covered when (m & ~mask) === (bits & ~mask).
 */
const covers = (cube, m) => ((m ^ cube.bits) & ~cube.mask) === 0;

function isImplicant(cube, table, nIn) {
  const free = [];
  for (let i = 0; i < nIn; i++) if (cube.mask & (1 << i)) free.push(i);
  if (free.length > 20) return false; // refuse to enumerate something absurd
  const total = 1 << free.length;
  for (let k = 0; k < total; k++) {
    let m = cube.bits & ~cube.mask;
    for (let j = 0; j < free.length; j++) if (k & (1 << j)) m |= 1 << free[j];
    if (!table[m]) return false;
  }
  return true;
}

/** Grow one minterm into a prime implicant, trying variables in the given order. */
function expand(m, table, nIn, order) {
  const cube = { bits: m, mask: 0 };
  for (const i of order) {
    const grown = { bits: cube.bits, mask: cube.mask | (1 << i) };
    if (isImplicant(grown, table, nIn)) cube.mask = grown.mask;
  }
  return cube;
}

/**
 * Cover the onset with prime implicants. `rand` drives both the order minterms
 * are attacked in and the direction each expands, so the result varies by seed.
 */
export function cover(table, nIn, rand = Math.random) {
  const onset = onsetOf(table);
  if (onset.length === 0) return { cubes: [], constant: 0 };
  if (onset.length === table.length) return { cubes: [], constant: 1 };

  const remaining = new Set(onset);
  const cubes = [];

  while (remaining.size) {
    // pick an uncovered minterm
    const pool = Array.from(remaining);
    const m = pool[Math.floor(rand() * pool.length)];

    const order = Array.from({ length: nIn }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }

    const c = expand(m, table, nIn, order);
    cubes.push(c);
    for (const x of Array.from(remaining)) if (covers(c, x)) remaining.delete(x);
  }

  // Expansion can leave a cube whose work is already done by the others.
  // Drop it only when the rest still cover the whole onset.
  const result = cubes.slice();
  for (let i = result.length - 1; i >= 0; i--) {
    const without = result.filter((_, j) => j !== i);
    if (without.length && onset.every(m => without.some(c => covers(c, m)))) result.splice(i, 1);
  }

  return { cubes: result, constant: null };
}

/** Literals of a cube: [variable index, polarity]. */
export function literalsOf(cube, nIn) {
  const lits = [];
  for (let i = 0; i < nIn; i++) {
    if (cube.mask & (1 << i)) continue;
    lits.push([i, (cube.bits >> i) & 1]);
  }
  return lits;
}
