// Reading real transactions, with their outcomes, off X Layer.
//
// The label is receipt.status: the transaction reverted, or it did not. Nobody
// assigns it and nobody can argue with it. Every field kept here is knowable
// BEFORE the transaction was sent, except `ok` and `gasUsed`, which are the
// outcome being predicted and must never be turned into features.
//
// This is the one extraction path. The offline harvester that builds fixtures
// and the live agent that runs unattended both call it, so what the agent sees
// in production is what the tests were written against.
import { XLAYER } from "./chain.mjs";

const MAX_BATCH = XLAYER.maxBatch;   // the public node refuses more than 10

export async function batch(reqs, rpcUrl = XLAYER.rpc) {
  if (reqs.length === 0) return [];
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(rpcUrl, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(reqs),
      });
      const j = await r.json();
      if (Array.isArray(j)) return j;
      throw new Error(JSON.stringify(j).slice(0, 120));
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise(res => setTimeout(res, 500 * (attempt + 1)));
    }
  }
}

export const one = async (method, params, rpcUrl = XLAYER.rpc) =>
  (await batch([{ jsonrpc: "2.0", id: 1, method, params }], rpcUrl))[0].result;

export const head = async (rpcUrl = XLAYER.rpc) => parseInt(await one("eth_blockNumber", [], rpcUrl), 16);

/**
 * Every user transaction in `[start, start + count)`, with its outcome.
 *
 * Deposit transactions (type 0x7e) are the L2's own system calls, one per
 * block, and always succeed. Counting them would hand the agent a free 100%
 * on a slice of traffic no policy ever gets to refuse.
 */
export async function readRange(start, count, { rpcUrl = XLAYER.rpc, onProgress } = {}) {
  const rows = [];
  for (let i = 0; i < count; i += MAX_BATCH) {
    const n = Math.min(MAX_BATCH, count - i);
    const nums = Array.from({ length: n }, (_, j) => start + i + j);

    const blocks = await batch(nums.map((b, j) => ({
      jsonrpc: "2.0", id: j, method: "eth_getBlockByNumber", params: ["0x" + b.toString(16), true],
    })), rpcUrl);
    const receipts = await batch(nums.map((b, j) => ({
      jsonrpc: "2.0", id: j, method: "eth_getBlockReceipts", params: ["0x" + b.toString(16)],
    })), rpcUrl);

    const byId = new Map(receipts.map(r => [r.id, r.result]));
    for (const b of blocks) {
      const blk = b.result, rcs = byId.get(b.id);
      if (!blk || !rcs) continue;
      const status = new Map(rcs.map(r => [r.transactionHash, r]));
      for (const t of blk.transactions) {
        if (t.type === "0x7e") continue;
        const rc = status.get(t.hash);
        if (!rc) continue;
        rows.push({
          b: parseInt(blk.number, 16),
          ts: parseInt(blk.timestamp, 16),
          i: parseInt(t.transactionIndex, 16),
          from: t.from,
          to: t.to,
          value: t.value,
          gas: parseInt(t.gas, 16),
          gasPrice: t.gasPrice ? parseInt(t.gasPrice, 16) : 0,
          nonce: parseInt(t.nonce, 16),
          inputLen: (t.input.length - 2) / 2,
          sel: t.input.length >= 10 ? t.input.slice(0, 10) : "",
          ok: parseInt(rc.status, 16),
          gasUsed: parseInt(rc.gasUsed, 16),
        });
      }
    }
    if (onProgress) onProgress(i + n, count, rows.length);
  }

  await resolveCode(rows, rpcUrl);
  rows.sort((a, b) => a.b - b.b || a.i - b.i);
  return rows;
}

/** Mark each destination as a contract or an account. One call per distinct
 *  address: the same few hundred addresses recur across thousands of rows. */
export async function resolveCode(rows, rpcUrl = XLAYER.rpc) {
  const targets = [...new Set(rows.map(r => r.to).filter(Boolean))];
  const isContract = new Map();
  for (let i = 0; i < targets.length; i += MAX_BATCH) {
    const slice = targets.slice(i, i + MAX_BATCH);
    const res = await batch(slice.map((a, j) => ({
      jsonrpc: "2.0", id: j, method: "eth_getCode", params: [a, "latest"],
    })), rpcUrl);
    res.forEach(r => { if (r.result !== undefined) isContract.set(slice[r.id], r.result.length > 2); });
  }
  for (const r of rows) r.code = isContract.get(r.to) ? 1 : 0;
  return rows;
}
