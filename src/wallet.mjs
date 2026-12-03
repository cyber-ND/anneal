// Signing and sending transactions on X Layer.
//
// This file is the only place in the project that can produce a signature, and
// it still holds no key: the key is read from the environment by whoever runs
// the agent. The repository is public, so a key committed here would be a key
// given away. See .env.example.
//
// Transactions are legacy (type 0) with an EIP-155 chain id. X Layer is a
// Polygon CDK chain and accepts typed transactions too, but legacy is accepted
// by every node on every fork, and nothing here benefits from a fee market.
import { keccak256 } from "./keccak.mjs";
import { sign, publicKey, N } from "./secp256k1.mjs";
import { encode, toMinimal } from "./rlp.mjs";
import { XLAYER, rpc } from "./chain.mjs";

const hex = b => Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
const fromHex = s => {
  const h = s.replace(/^0x/, "");
  const o = new Uint8Array(h.length / 2);
  for (let i = 0; i < o.length; i++) o[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return o;
};

/** Read a 32-byte private key from a hex string, with or without 0x. */
export function toPrivateKey(s) {
  const h = (s || "").trim().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(h)) throw new Error("wallet: private key must be 64 hex characters");
  const k = BigInt("0x" + h);
  if (k <= 0n || k >= N) throw new Error("wallet: private key out of range");
  return k;
}

/** The address a key controls: last 20 bytes of the hash of the public key. */
export function addressOf(priv) {
  return "0x" + hex(keccak256(publicKey(priv).subarray(1)).subarray(12));
}

/**
 * EIP-55 checksum casing. Worth doing even though every comparison here is
 * lowercased: a checksummed address printed in a log is one a human can check
 * against their wallet, and a lowercase one is not.
 */
export function checksum(addr) {
  const a = addr.replace(/^0x/, "").toLowerCase();
  const h = hex(keccak256(new TextEncoder().encode(a)));
  let out = "0x";
  for (let i = 0; i < a.length; i++) out += parseInt(h[i], 16) >= 8 ? a[i].toUpperCase() : a[i];
  return out;
}

/**
 * Sign a legacy transaction.
 *
 * EIP-155 puts the chain id into the payload that gets hashed, so a signature
 * made for X Layer cannot be replayed on Base, which runs the same contracts at
 * the same addresses. That is not hypothetical here: the TapeOut factory has
 * identical addresses on both chains.
 */
export function signTransaction(tx, priv, chainId = XLAYER.chainId) {
  const to = tx.to ? fromHex(tx.to) : new Uint8Array(0);
  const data = tx.data ? fromHex(tx.data) : new Uint8Array(0);
  const fields = [
    toMinimal(tx.nonce),
    toMinimal(tx.gasPrice),
    toMinimal(tx.gas),
    to,
    toMinimal(tx.value || 0),
    data,
  ];

  const forSigning = encode([...fields, toMinimal(chainId), new Uint8Array(0), new Uint8Array(0)]);
  const { r, s, recovery } = sign(keccak256(forSigning), priv);
  const v = BigInt(chainId) * 2n + 35n + BigInt(recovery & 1);

  const raw = encode([...fields, toMinimal(v), toMinimal(r), toMinimal(s)]);
  return { raw: "0x" + hex(raw), hash: "0x" + hex(keccak256(raw)), v, r, s };
}

/**
 * Sign and broadcast, then wait for the receipt.
 *
 * Nothing is sent until the same call has been simulated with eth_call and the
 * gas estimated, because both of those are free and a failed transaction is
 * not: it burns its gas and tells you nothing the simulation would not have.
 */
export async function sendTransaction(tx, priv, { chainId = XLAYER.chainId, confirmations = 1, timeoutMs = 180000, log = () => {} } = {}) {
  const from = addressOf(priv);

  const simulated = await rpc("eth_call", [{
    from, to: tx.to, data: tx.data,
    value: "0x" + BigInt(tx.value || 0).toString(16),
  }, "latest"]).catch(e => { throw new Error("would revert: " + (e.message || e)); });

  const gas = tx.gas ?? Math.ceil(Number(BigInt(await rpc("eth_estimateGas", [{
    from, to: tx.to, data: tx.data, value: "0x" + BigInt(tx.value || 0).toString(16),
  }]))) * 1.25);

  const nonce = tx.nonce ?? Number(BigInt(await rpc("eth_getTransactionCount", [from, "pending"])));
  const gasPrice = tx.gasPrice ?? BigInt(await rpc("eth_gasPrice", []));

  const signed = signTransaction({ ...tx, nonce, gas, gasPrice }, priv, chainId);
  log(`  sending ${signed.hash} (nonce ${nonce}, gas ${gas})`);

  const sent = await rpc("eth_sendRawTransaction", [signed.raw]);
  if (sent.toLowerCase() !== signed.hash.toLowerCase()) {
    log(`  note: node reports hash ${sent}, we computed ${signed.hash}`);
  }

  const receipt = await waitForReceipt(sent, { confirmations, timeoutMs, log });
  if (receipt.status !== "0x1") throw new Error("transaction reverted on chain: " + sent);
  return { ...receipt, hash: sent, simulated, gasUsed: Number(BigInt(receipt.gasUsed)) };
}

export async function waitForReceipt(hash, { confirmations = 1, timeoutMs = 180000, log = () => {} } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const r = await rpc("eth_getTransactionReceipt", [hash]).catch(() => null);
    if (r) {
      if (confirmations <= 1) return r;
      const head = Number(BigInt(await rpc("eth_blockNumber", [])));
      if (head - Number(BigInt(r.blockNumber)) + 1 >= confirmations) return r;
    }
    if (Date.now() > until) throw new Error("timed out waiting for " + hash);
    await new Promise(res => setTimeout(res, 2000));
  }
}

/** The token id from the ERC-721 Transfer log a mint emits. */
export const TRANSFER_TOPIC = "0x" + hex(keccak256(new TextEncoder().encode("Transfer(address,address,uint256)")));
export function mintedTokenId(receipt) {
  for (const l of receipt.logs || []) {
    if ((l.topics || []).length === 4 && l.topics[0].toLowerCase() === TRANSFER_TOPIC) {
      return Number(BigInt(l.topics[3]));
    }
  }
  return null;
}
