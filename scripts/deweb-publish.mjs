// Prepare the console for DeWEB: split it into chunks, hash it, and build the
// exact transactions that put it on X Layer.
//
// This script never signs anything and never holds a key. It produces calldata
// that the site owner's own wallet signs, which is the same reason the agent
// itself will never hold one: the irreversible step stays with the human.
//
// Run with --container <address> once you own a circuit. Without it the script
// still reports the size, the chunking and the cost.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { XLAYER, rpc, call, u256 } from "../src/chain.mjs";

const SITE = XLAYER.siteRegistry;
const BINDING = XLAYER.domainBinding;
const SEL = {
  putFile: "fab2ed82",       // putFile(address,string,string,bytes32,bytes)
  appendChunk: "e2b51347",   // appendChunk(address,string,uint256,bytes)
  setFallback: "4dc21ad0",   // setFallback(address,string)
  monthlyFee: "8cfd3e40",    // monthlyFee()
  isOpenedContainer: "8951bab2",
};

const CHUNK_MAX = 24000;     // bytes per chunk, fixed by the contract
const MAX_CHUNKS = 350;      // so 8,400,000 bytes per file

const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const container = (arg("--container") || "").toLowerCase();
const pagePath = arg("--path") || "/index.html";

/* ---- ABI encoding, by hand: no dependencies anywhere in this project ---- */
const hex = b => Buffer.from(b).toString("hex");
const padR = h => h.padEnd(Math.ceil(h.length / 64) * 64, "0");
const encAddr = a => u256(BigInt(a || "0x0"));
const encBytes = b => u256(b.length) + padR(hex(b));
const encStr = s => encBytes(Buffer.from(s, "utf8"));

/** Head/tail encoding for (address, string, string, bytes32, bytes). */
export function encodePutFile(container, path, contentType, sha256, data) {
  const head = 5 * 32;
  const p = encStr(path), c = encStr(contentType), d = encBytes(data);
  const offPath = head;
  const offType = offPath + p.length / 2;
  const offData = offType + c.length / 2;
  return SEL.putFile + encAddr(container) + u256(offPath) + u256(offType)
       + sha256.replace(/^0x/, "") + u256(offData) + p + c + d;
}
export function encodeAppend(container, path, index, data) {
  const head = 4 * 32;
  const p = encStr(path), d = encBytes(data);
  return SEL.appendChunk + encAddr(container) + u256(head) + u256(index)
       + u256(head + p.length / 2) + p + d;
}
export function encodeFallback(container, path) {
  return SEL.setFallback + encAddr(container) + u256(2 * 32) + encStr(path);
}

/* ---- run ---- */
// Importable without side effects, so the audit can test the encoders.
const RUN_DIRECTLY = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop());
if (!RUN_DIRECTLY) { /* imported for its encoders only */ } else { await main(); }

async function main(){
/* ---- the page ---- */
const file = readFileSync(new URL("../ui/index.html", import.meta.url).pathname);
const sha = "0x" + createHash("sha256").update(file).digest("hex");
const chunks = [];
for (let i = 0; i < file.length; i += CHUNK_MAX) chunks.push(file.subarray(i, i + CHUNK_MAX));

console.log("\nPublishing the ANNEAL console to DeWEB on X Layer");
console.log("=".repeat(70));
console.log(`page            ${file.length.toLocaleString("en-US")} bytes`);
console.log(`sha256          ${sha}`);
console.log(`chunks          ${chunks.length} of at most ${CHUNK_MAX.toLocaleString("en-US")} bytes  (limit ${MAX_CHUNKS})`);
console.log(`transactions    ${chunks.length + 1}  (one putFile, ${chunks.length - 1} appendChunk, one setFallback)`);

if (chunks.length > MAX_CHUNKS) {
  console.log(`\nTOO LARGE: ${chunks.length} chunks exceeds the ${MAX_CHUNKS}-chunk limit for one file.`);
  process.exit(1);
}

/* ---- cost ---- */
// DeWEB stores file bytes as the runtime code of one contract per chunk, so the
// dominant term is the 200 gas per byte of deployed code. Calldata is 16 gas per
// non-zero byte and 4 per zero byte. These are protocol constants, so this is an
// estimate from first principles rather than a measurement; treat it as a floor.
const gasPrice = BigInt(await rpc("eth_gasPrice", []));
let totalGas = 0n;
const txs = [];
chunks.forEach((c, i) => {
  const data = i === 0
    ? encodePutFile(container, pagePath, "text/html; charset=utf-8", sha, c)
    : encodeAppend(container, pagePath, i, c);
  const bytes = Buffer.from(data, "hex");
  let calldataGas = 0;
  for (const b of bytes) calldataGas += b === 0 ? 4 : 16;
  const gas = BigInt(21000 + calldataGas + c.length * 200 + 40000);
  totalGas += gas;
  txs.push({ step: i + 1, kind: i === 0 ? "putFile" : "appendChunk", chunkBytes: c.length, gas: Number(gas), to: SITE, data: "0x" + data });
});
const fbData = encodeFallback(container, pagePath);
totalGas += 60000n;
txs.push({ step: txs.length + 1, kind: "setFallback", gas: 60000, to: SITE, data: "0x" + fbData });

const okb = Number(totalGas * gasPrice) / 1e18;
console.log(`\ngas price       ${Number(gasPrice) / 1e9} gwei (live)`);
console.log(`estimated gas   ${Number(totalGas).toLocaleString("en-US")}`);
console.log(`estimated cost  ${okb.toFixed(6)} OKB to put the whole page on chain`);

/* ---- the name ---- */
try {
  const fee = BigInt(await call(BINDING, SEL.monthlyFee));
  console.log(`name            ${Number(fee) / 1e18} OKB per 30 days (DomainBinding.monthlyFee, live)`);
} catch (e) {
  console.log(`name            could not read monthlyFee: ${e.message}`);
}

/* ---- is the container ready? ---- */
if (container) {
  try {
    const open = await call(SITE, SEL.isOpenedContainer + encAddr(container));
    const isOpen = BigInt(open) === 1n;
    console.log(`container       ${container} ${isOpen ? "is open and ready" : "is NOT an opened container yet"}`);
  } catch (e) {
    console.log(`container       check failed: ${e.message}`);
  }
} else {
  console.log(`container       none given. Pass --container 0x... once you own a circuit;`);
  console.log(`                the calldata below has a zero address in that slot until then.`);
}

const out = new URL("../ui/deweb-txs.json", import.meta.url).pathname;
writeFileSync(out, JSON.stringify({
  page: pagePath, bytes: file.length, sha256: sha, chunks: chunks.length,
  chain: XLAYER.chainId, siteRegistry: SITE, container: container || null,
  estimatedGas: Number(totalGas), estimatedOKB: okb, txs,
}, null, 1));
console.log(`\n${txs.length} transactions written to ${out}`);
console.log("Sign them in order with the container owner's wallet. Nothing here touches a key.");
}
