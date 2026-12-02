// Pull real X Layer transactions, with their outcomes, into a reproducible file.
//
// The label is receipt.status: the transaction reverted, or it did not. Nobody
// assigns it and nobody can argue with it. Every feature is computed later from
// fields knowable BEFORE the transaction was sent, so the agent is never shown
// anything from the future.
//
// Deposit transactions (type 0x7e) are the L2's own system calls, one per block,
// and always succeed. They are not user traffic and are skipped.
import { writeFileSync } from "node:fs";

const RPC = "https://rpc.xlayer.tech";
const MAX_BATCH = 10; // the public node refuses more

async function batch(reqs) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(RPC, {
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
const one = async (method, params) => (await batch([{ jsonrpc: "2.0", id: 1, method, params }]))[0].result;

const BLOCKS = Number(process.argv[2] || 1500);
const OUT = process.argv[3] || new URL("../fixtures/xlayer-txs.jsonl", import.meta.url).pathname;

const head = parseInt(await one("eth_blockNumber", []), 16);
const start = head - BLOCKS - 30; // stay clear of the unsettled tip
console.log(`harvesting blocks ${start}..${start + BLOCKS - 1} (head ${head})`);

const rows = [];
for (let i = 0; i < BLOCKS; i += MAX_BATCH) {
  const n = Math.min(MAX_BATCH, BLOCKS - i);
  const blocks = await batch(Array.from({ length: n }, (_, j) => ({
    jsonrpc: "2.0", id: j, method: "eth_getBlockByNumber", params: ["0x" + (start + i + j).toString(16), true],
  })));
  const receipts = await batch(Array.from({ length: n }, (_, j) => ({
    jsonrpc: "2.0", id: j, method: "eth_getBlockReceipts", params: ["0x" + (start + i + j).toString(16)],
  })));

  const byId = new Map(receipts.map(r => [r.id, r.result]));
  for (const b of blocks) {
    const blk = b.result, rcs = byId.get(b.id);
    if (!blk || !rcs) continue;
    const status = new Map(rcs.map(r => [r.transactionHash, r]));
    for (const t of blk.transactions) {
      if (t.type === "0x7e") continue;              // L2 system deposit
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
  if ((i / MAX_BATCH) % 20 === 0) console.log(`  ${i + n}/${BLOCKS} blocks, ${rows.length} txs`);
}

// Is each destination a contract? One call per distinct address, cached.
const targets = [...new Set(rows.map(r => r.to).filter(Boolean))];
console.log(`resolving ${targets.length} distinct destinations...`);
const isContract = new Map();
for (let i = 0; i < targets.length; i += MAX_BATCH) {
  const slice = targets.slice(i, i + MAX_BATCH);
  const res = await batch(slice.map((a, j) => ({
    jsonrpc: "2.0", id: j, method: "eth_getCode", params: [a, "latest"],
  })));
  res.forEach(r => { if (r.result !== undefined) isContract.set(slice[r.id], r.result.length > 2); });
}
for (const r of rows) r.code = isContract.get(r.to) ? 1 : 0;

rows.sort((a, b) => a.b - b.b || a.i - b.i);
writeFileSync(OUT, rows.map(r => JSON.stringify(r)).join("\n"));

const reverts = rows.filter(r => !r.ok).length;
console.log(`\n${rows.length} transactions, ${reverts} reverted (${(reverts / rows.length * 100).toFixed(2)}%)`);
console.log(`distinct senders ${new Set(rows.map(r => r.from)).size}, destinations ${targets.length}`);
console.log(`written to ${OUT}`);
