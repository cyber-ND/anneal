// Pull real X Layer transactions, with their outcomes, into a reproducible file.
//
// The extraction itself lives in src/feed.mjs, which the live agent also uses.
// Keeping one path means a fixture built here and a block seen in production go
// through exactly the same code.
import { writeFileSync } from "node:fs";
import { readRange, head } from "../src/feed.mjs";

const BLOCKS = Number(process.argv[2] || 1500);
const OUT = process.argv[3] || new URL("../fixtures/xlayer-txs.jsonl", import.meta.url).pathname;

const tip = await head();
const start = tip - BLOCKS - 30;  // stay clear of the unsettled tip
console.log(`harvesting blocks ${start}..${start + BLOCKS - 1} (head ${tip})`);

const rows = await readRange(start, BLOCKS, {
  onProgress: (done, total, n) => { if (done % 200 === 0 || done === total) console.log(`  ${done}/${total} blocks, ${n} txs`); },
});

writeFileSync(OUT, rows.map(r => JSON.stringify(r)).join("\n"));
console.log(`wrote ${rows.length} transactions to ${OUT}`);
