// keccak256, the hash Ethereum uses everywhere: addresses, selectors, and the
// digest a transaction signature commits to.
//
// Node ships sha3-256, which is NOT this. SHA-3 appends 0x06 before padding and
// Keccak appends 0x01, so the two differ on every input. Getting that wrong
// produces a hash that looks fine and verifies nowhere.
//
// The round constants are GENERATED from the LFSR the spec defines rather than
// typed in from a table. A single transposed digit in 24 hand-copied 64-bit
// constants is invisible on inspection and fatal in use.

const MASK = (1n << 64n) - 1n;
const rotl = (x, n) => n === 0n ? x : ((x << n) | (x >> (64n - n))) & MASK;

/** The 24 round constants, from the spec's own 8-bit LFSR. */
const RC = (() => {
  const out = [];
  let lfsr = 1;
  for (let round = 0; round < 24; round++) {
    let rc = 0n;
    for (let j = 0; j <= 6; j++) {
      // bit position 2^j - 1 within the lane
      const bit = (1 << j) - 1;
      if (lfsr & 1) rc ^= 1n << BigInt(bit);
      // x^8 + x^6 + x^5 + x^4 + 1
      lfsr = (lfsr & 0x80) ? ((lfsr << 1) ^ 0x71) & 0xff : (lfsr << 1) & 0xff;
    }
    out.push(rc);
  }
  return out;
})();

// Rho rotation offsets, indexed i = x + 5y.
const ROT = [
   0n,  1n, 62n, 28n, 27n,
  36n, 44n,  6n, 55n, 20n,
   3n, 10n, 43n, 25n, 39n,
  41n, 45n, 15n, 21n,  8n,
  18n,  2n, 61n, 56n, 14n,
];

// Destination lane of the pi step: B[y, 2x+3y] <- A[x, y].
const PI = (() => {
  const out = new Array(25);
  for (let x = 0; x < 5; x++) {
    for (let y = 0; y < 5; y++) out[x + 5 * y] = y + 5 * ((2 * x + 3 * y) % 5);
  }
  return out;
})();

function permute(A) {
  const B = new Array(25), C = new Array(5), D = new Array(5);
  for (let r = 0; r < 24; r++) {
    for (let x = 0; x < 5; x++) C[x] = A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20];
    for (let x = 0; x < 5; x++) D[x] = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1n);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) A[x + 5 * y] ^= D[x];

    for (let i = 0; i < 25; i++) B[PI[i]] = rotl(A[i], ROT[i]);

    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        A[x + 5 * y] = B[x + 5 * y] ^ ((~B[((x + 1) % 5) + 5 * y] & MASK) & B[((x + 2) % 5) + 5 * y]);
      }
    }
    A[0] ^= RC[r];
  }
}

const RATE = 136;   // 1088 bits, the rate for keccak256

/** @param {Uint8Array} input @returns {Uint8Array} 32 bytes */
export function keccak256(input) {
  const msg = input instanceof Uint8Array ? input : new Uint8Array(input);

  // Keccak padding: 0x01, zeros, then the top bit of the final rate byte.
  const padLen = RATE - (msg.length % RATE);
  const buf = new Uint8Array(msg.length + padLen);
  buf.set(msg, 0);
  buf[msg.length] = 0x01;
  buf[buf.length - 1] |= 0x80;

  const A = new Array(25).fill(0n);
  for (let off = 0; off < buf.length; off += RATE) {
    for (let i = 0; i < RATE / 8; i++) {
      let lane = 0n;
      for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(buf[off + i * 8 + b]);
      A[i] ^= lane;
    }
    permute(A);
  }

  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = A[i];
    for (let b = 0; b < 8; b++) { out[i * 8 + b] = Number(lane & 0xffn); lane >>= 8n; }
  }
  return out;
}

export const keccakHex = input => Array.from(keccak256(input)).map(x => x.toString(16).padStart(2, "0")).join("");
export const utf8 = s => new TextEncoder().encode(s);
