// Announce a generation on TapeSend, so the agent's changelog is on chain and
// nobody (us included) can edit it afterwards.
//
// Like the DeWEB publisher, this signs nothing. It builds the calldata; the
// circuit holder's wallet sends it.
//
//   send(address circuits, uint256 tokenId, bytes32 to, bytes32 ref, bytes payload)
//
// `circuits` + `tokenId` identify the sender: a circuit NFT, not an address, so
// the message is signed by something that itself has a public history.
// `to` is an endpoint id, which is chainId and container packed into 32 bytes.
import { readFileSync, writeFileSync } from "node:fs";
import { XLAYER, rpc, u256 } from "../src/chain.mjs";

export const HUB = "0xe61a9c7213a6aa616c246a2b569e555b417b25ee";
const SEL_SEND = "a181b579";              // send(address,uint256,bytes32,bytes32,bytes)
const ZERO32 = "0".repeat(64);
// TapeKit pins the hub implementations it trusts per chain. For X Layer it
// lists 0xdcc5...f9c6; the chain currently answers with a different one, so
// this is reported rather than assumed. Check before relying on it.
const PINNED_XLAYER_IMPL = "0xdcc57797089ebd9f26e686379a4323f353a3f9c6";

/** chainId and container packed into one 32-byte endpoint id. */
export function endpointId(chainId, container) {
  const a = String(container).toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a) || /^0x0{40}$/.test(a)) throw new Error("bad container address");
  return "0x" + "0".repeat(8) + BigInt(chainId).toString(16).padStart(16, "0") + a.slice(2);
}

export function encodeSend({ circuits, tokenId, to, ref = "0x" + ZERO32, payload }) {
  const body = Buffer.from(payload, "utf8");
  const head = 5 * 32;
  const data = SEL_SEND
    + u256(BigInt(circuits))
    + u256(tokenId)
    + to.replace(/^0x/, "").padStart(64, "0")
    + ref.replace(/^0x/, "").padStart(64, "0")
    + u256(head)
    + u256(body.length)
    + body.toString("hex").padEnd(Math.ceil(body.length / 32) * 64, "0");
  return { to: HUB, data: "0x" + data, bytes: body.length };
}

/** The message itself: what changed, why, and what anyone can check. */
export function announcement(gen, prev) {
  const lines = [
    `ANNEAL generation ${gen.index}`,
    ``,
    `gates    ${gen.nand}   depth ${gen.depth}   cost ${gen.cost.toLocaleString("en-US")}`,
    `netlist  ${gen.bytes} bytes on chain`,
    `reason   ${gen.reason}`,
  ];
  if (prev) {
    lines.push(`before   generation ${prev.index}: ${prev.nand} gates, depth ${prev.depth}, cost ${prev.cost.toLocaleString("en-US")}`);
  }
  lines.push(``, `Proven over every input before publishing. Run it yourself: eval() is a free read.`);
  return lines.join("\n");
}

/* ---- run ---- */
// Importable without side effects: the audit pulls encodeSend and endpointId
// out of here, and importing a module should not fire off a script.
const RUN_DIRECTLY = process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop());
if (RUN_DIRECTLY) await main();

async function main(){
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const circuits = arg("--processor");
const tokenId = arg("--id");
const toContainer = arg("--to");

const data = JSON.parse(readFileSync(new URL("../ui/data.json", import.meta.url).pathname, "utf8"));
const gens = data.generations;

console.log("\nTapeSend announcements for the ANNEAL lineage");
console.log("=".repeat(68));

const code = await rpc("eth_getCode", [HUB, "latest"]);
const impl = await rpc("eth_getStorageAt", [HUB, "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc", "latest"]);
const implAddr = "0x" + impl.slice(-40);
console.log(`hub            ${HUB}`);
console.log(`deployed       ${code.length > 4 ? "yes" : "NO"} on X Layer (chain ${XLAYER.chainId})`);
console.log(`implementation ${implAddr}`);
if (implAddr !== PINNED_XLAYER_IMPL) {
  console.log(`               WARNING: TapeKit pins ${PINNED_XLAYER_IMPL} for this chain.`);
  console.log(`               The hub has been upgraded since. Verify it before trusting delivery.`);
}

const msgs = gens.slice(1).map((g, i) => {
  const text = announcement(g, gens[i]);
  const tx = (circuits && tokenId && toContainer)
    ? encodeSend({ circuits, tokenId, to: endpointId(XLAYER.chainId, toContainer), payload: text })
    : { to: HUB, data: null, bytes: Buffer.byteLength(text) };
  return { generation: g.index, text, tx };
});

for (const m of msgs) {
  console.log(`\n--- generation ${m.generation} (${m.tx.bytes} bytes) ---`);
  console.log(m.text);
}

if (!circuits) {
  console.log(`\nNo sender given, so no calldata was built.`);
  console.log(`Pass --processor 0x... --id <tokenId> --to 0x<container> once the agent owns a circuit.`);
} else {
  const out = new URL("../ui/tapesend-txs.json", import.meta.url).pathname;
  writeFileSync(out, JSON.stringify({ hub: HUB, chain: XLAYER.chainId, messages: msgs }, null, 1));
  console.log(`\n${msgs.length} message transactions written to ${out}`);
}
}
