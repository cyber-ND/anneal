// secp256k1 ECDSA signing, enough of it to sign an Ethereum transaction.
//
// Nonces are RFC 6979 deterministic, not random. A repeated or predictable
// nonce leaks the private key outright, and this code may run unattended on a
// server, where a weak entropy source would be nobody's fault and still fatal.
// Deterministic nonces remove the question: the same message and key always
// produce the same signature, which also makes the tests reproducible.
import { createHmac } from "node:crypto";

export const P = 2n ** 256n - 2n ** 32n - 977n;
export const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const GX = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n;
const GY = 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n;

const mod = (a, m = P) => ((a % m) + m) % m;

/** Extended Euclid. Faster here than Fermat's little theorem by exponentiation. */
function inv(a, m = P) {
  let [lo, hi] = [mod(a, m), m];
  let [x0, x1] = [1n, 0n];
  while (lo > 1n) {
    const q = hi / lo;
    [lo, hi] = [hi - q * lo, lo];
    [x0, x1] = [x1 - q * x0, x0];
  }
  return mod(x0, m);
}

// Jacobian coordinates: one inversion at the end instead of one per step.
const jDouble = ([X, Y, Z]) => {
  if (Y === 0n) return [0n, 1n, 0n];
  const A = mod(X * X), B = mod(Y * Y), C = mod(B * B);
  const D = mod(2n * (mod((X + B) * (X + B)) - A - C));
  const E = mod(3n * A), F = mod(E * E);
  const X3 = mod(F - 2n * D);
  return [X3, mod(E * (D - X3) - 8n * C), mod(2n * Y * Z)];
};

function jAdd(p, q) {
  const [X1, Y1, Z1] = p, [X2, Y2, Z2] = q;
  if (Z1 === 0n) return q;
  if (Z2 === 0n) return p;
  const Z1Z1 = mod(Z1 * Z1), Z2Z2 = mod(Z2 * Z2);
  const U1 = mod(X1 * Z2Z2), U2 = mod(X2 * Z1Z1);
  const S1 = mod(Y1 * Z2 * Z2Z2), S2 = mod(Y2 * Z1 * Z1Z1);
  const H = mod(U2 - U1), r = mod(2n * (S2 - S1));
  if (H === 0n) return r === 0n ? jDouble(p) : [0n, 1n, 0n];
  const I = mod(mod(2n * H) * mod(2n * H)), J = mod(H * I);
  const V = mod(U1 * I);
  const X3 = mod(r * r - J - 2n * V);
  return [X3, mod(r * (V - X3) - 2n * S1 * J), mod(mod((Z1 + Z2) * (Z1 + Z2)) - Z1Z1 - Z2Z2) * H % P];
}

/**
 * Scalar multiplication.
 *
 * The dummy add on the zero branch keeps the per-bit work uniform. Treat that
 * as tidiness, not as a constant-time guarantee: a JIT may fold the discarded
 * call away, and JavaScript gives no control over branch timing or caches
 * anyway. The real defence is that the key signing here is a throwaway holding
 * a fraction of an OKB, on a machine the operator already controls.
 */
function mul(k, point = [GX, GY, 1n]) {
  let acc = [0n, 1n, 0n], add = point;
  for (let i = 0n; i < 256n; i++) {
    if ((k >> i) & 1n) acc = jAdd(acc, add);
    else jAdd(acc, add);                       // discarded; see the note above
    add = jDouble(add);
  }
  return acc;
}

/** Jacobian to affine. */
function affine([X, Y, Z]) {
  if (Z === 0n) throw new Error("secp256k1: point at infinity");
  const iz = inv(Z), iz2 = mod(iz * iz);
  return [mod(X * iz2), mod(Y * iz2 * iz)];
}

const b32 = n => { const h = n.toString(16).padStart(64, "0"); const o = new Uint8Array(32); for (let i = 0; i < 32; i++) o[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16); return o; };
const num = b => BigInt("0x" + Array.from(b).map(x => x.toString(16).padStart(2, "0")).join(""));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
const hmac = (key, ...msg) => new Uint8Array(createHmac("sha256", Buffer.from(key)).update(Buffer.from(cat(...msg))).digest());

/** Uncompressed public key, 65 bytes starting 0x04. */
export function publicKey(priv) {
  const [x, y] = affine(mul(priv));
  return cat(Uint8Array.of(4), b32(x), b32(y));
}

/** RFC 6979 nonce, with the rejection loop the spec requires. */
function nonce(priv, h) {
  let v = new Uint8Array(32).fill(1);
  let k = new Uint8Array(32).fill(0);
  const pb = b32(priv);
  k = hmac(k, v, Uint8Array.of(0), pb, h); v = hmac(k, v);
  k = hmac(k, v, Uint8Array.of(1), pb, h); v = hmac(k, v);
  for (;;) {
    v = hmac(k, v);
    const t = num(v);
    if (t >= 1n && t < N) return t;
    k = hmac(k, v, Uint8Array.of(0)); v = hmac(k, v);
  }
}

/**
 * Sign a 32-byte digest.
 * @returns {{r: bigint, s: bigint, recovery: number}}
 *
 * `s` is forced into the lower half of the order. Both s and N-s are valid
 * signatures over the same message, and a chain that accepted either would let
 * one transaction have two hashes, so Ethereum rejects the high form outright.
 * Flipping s flips which of the two candidate R points matches, so the recovery
 * bit flips with it.
 */
export function sign(digest, priv) {
  if (digest.length !== 32) throw new Error("secp256k1: digest must be 32 bytes");
  if (priv <= 0n || priv >= N) throw new Error("secp256k1: private key out of range");
  const z = num(digest) % N;
  const k = nonce(priv, digest);
  const [rx, ry] = affine(mul(k));
  const r = rx % N;
  if (r === 0n) throw new Error("secp256k1: r is zero");
  let s = mod(inv(k, N) * (z + r * priv), N);
  let recovery = Number(ry & 1n) | (rx > N ? 2 : 0);
  if (s > N / 2n) { s = N - s; recovery ^= 1; }
  return { r, s, recovery };
}

export { b32 as toBytes32 };
