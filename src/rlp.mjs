// RLP, the encoding a pre-typed Ethereum transaction is serialised with.
//
// Only the encoder is here, and only for byte strings and lists, which is all a
// transaction is. Integers are encoded as the SHORTEST big-endian byte string
// with no leading zero, and zero encodes as the EMPTY string, not as 0x00.
// Treating zero as a single byte produces a transaction that is well formed,
// hashes differently, and is rejected with no useful error.

const u8 = x => x instanceof Uint8Array ? x : new Uint8Array(x);

/** A non-negative integer as its minimal big-endian bytes. */
export function toMinimal(n) {
  let v = BigInt(n);
  if (v < 0n) throw new Error("rlp: negative");
  if (v === 0n) return new Uint8Array(0);
  let h = v.toString(16);
  if (h.length % 2) h = "0" + h;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const cat = arrays => {
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let p = 0;
  for (const a of arrays) { out.set(a, p); p += a.length; }
  return out;
};

function header(len, offset) {
  if (len < 56) return Uint8Array.of(offset + len);
  const l = toMinimal(len);
  return cat([Uint8Array.of(offset + 55 + l.length), l]);
}

export function encode(item) {
  if (Array.isArray(item)) {
    const body = cat(item.map(encode));
    return cat([header(body.length, 0xc0), body]);
  }
  const b = u8(item);
  if (b.length === 1 && b[0] < 0x80) return b;
  return cat([header(b.length, 0x80), b]);
}
