// Put the generations ANNEAL has already designed on chain, in order.
//
// The runner publishes each generation as it decides on it. This is for the
// lineage that was designed before the wallet could pay — it is a backfill, and
// it says so: every circuit it publishes is one the agent reasoned its way to
// offline, with the evidence and the proof already recorded in ui/data.json.
//
//   node scripts/publish-lineage.mjs            # dry run, costs nothing
//   node scripts/publish-lineage.mjs --live     # broadcast
//
// Same guards as the runner: --live to broadcast, a spend cap in OKB checked
// before each transaction and against the running total, and every tape-out
// simulated first so a bad netlist is free to discover.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { SEL, u256, call, rpc, encodeBytesArg, tapeoutFee, dryRunTapeout } from "../src/chain.mjs";
import { toPrivateKey, addressOf, checksum, sendTransaction, mintedTokenId } from "../src/wallet.mjs";
import { TSEL, balanceData } from "../src/transistors.mjs";
import { decodeBody } from "../src/tapnet.mjs";
import { flag as hasFlag, opt as argOpt, num as argNum, withinBudget } from "../src/guards.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const LIVE = hasFlag(argv, "--live");

let MAX_SPEND, PROCESSOR;
try {
  MAX_SPEND = argNum(argv, "--max-spend", 0.02);
  PROCESSOR = (argOpt(argv, "--processor", process.env.ANNEAL_PROCESSOR) || "").toLowerCase();
} catch (e) { console.error(e.message); process.exit(1); }
if (!PROCESSOR) { console.error("No processor. Set ANNEAL_PROCESSOR or pass --processor."); process.exit(1); }

const KEY = process.env.ANNEAL_PRIVATE_KEY;
const priv = KEY ? toPrivateKey(KEY) : null;
if (LIVE && !priv) { console.error("--live needs ANNEAL_PRIVATE_KEY."); process.exit(1); }
const ME = priv ? addressOf(priv) : (process.env.ANNEAL_ADDRESS || "").toLowerCase();

// Validity is asked where the simulation address can pay in transistors; see
// TRANSISTORS.md. Every processor runs the same implementation.
const SHAPE_PROCESSOR = "0x839bdd6fa7a66416a609a735e11de5411b98574e";
const SIM_FROM = "0x571d447f4f24688ec35ccf07f1d6993655f6af15";

const bytes = hex => Uint8Array.from(hex.match(/../g).map(h => parseInt(h, 16)));
const okb = wei => Number(wei) / 1e18;
const log = (...a) => console.log(...a);

const data = JSON.parse(readFileSync(join(root, "ui/data.json"), "utf8"));
const gens = data.generations;
const fee = await tapeoutFee(PROCESSOR);
const token = "0x" + (await call(PROCESSOR, TSEL.transistors)).slice(26);
const held = BigInt(await call(token, balanceData(ME, 0).replace(/^0x/, "")));
const gatesNeeded = gens.reduce((n, g) => n + g.nand, 0);

log(`processor   ${checksum(PROCESSOR)}`);
log(`publishing  ${gens.length} generations, ${gatesNeeded} gates in total`);
log(`transistors ${held} held${held < BigInt(gatesNeeded) ? `  — NOT ENOUGH, ${gatesNeeded} are burnt` : ""}`);
log(`fee         ${okb(fee)} OKB each, ${okb(fee) * gens.length} in total, cap ${MAX_SPEND}\n`);
if (held < BigInt(gatesNeeded)) process.exit(1);

const published = [];
let spent = 0;

for (const g of gens) {
  const net = bytes(g.netlist);
  const c = decodeBody(net, g.nIn, g.nOut);   // refuse to publish what we cannot parse back
  if (c.nNand !== g.nand) throw new Error(`generation ${g.index}: ${c.nNand} gates decoded, ${g.nand} recorded`);

  log(`generation ${g.index}  ${g.nand} gates, depth ${g.depth}, cost ${g.cost}, ${net.length} bytes`);
  log(`            ${g.reason}`);

  const shape = await dryRunTapeout(SHAPE_PROCESSOR, net, g.nIn, g.nOut, SIM_FROM, await tapeoutFee(SHAPE_PROCESSOR));
  if (!shape.accepted) { log(`            REJECTED: ${shape.reason || "no reason given"}`); process.exit(1); }

  if (!withinBudget(spent, okb(fee), MAX_SPEND)) {
    log(`            REFUSING: ${spent} + ${okb(fee)} OKB against a cap of ${MAX_SPEND}`);
    process.exit(1);
  }

  if (!LIVE) { log(`            accepted; not live, nothing broadcast\n`); continue; }

  const calldata = "0x" + SEL.tapeout + u256(0x60) + u256(g.nIn) + u256(g.nOut) + encodeBytesArg(net);
  const r = await sendTransaction({ to: PROCESSOR, data: calldata, value: fee }, priv, { log: m => log("           ", m) });
  const id = mintedTokenId(r);
  spent += okb(fee) + okb(BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice || 0));
  published.push({ index: g.index, id, tx: r.hash });
  log(`            circuit #${id}  ${r.hash}\n`);
}

if (LIVE) {
  const out = { processor: PROCESSOR, owner: checksum(ME), publishedAt: new Date().toISOString(), circuits: published };
  writeFileSync(join(root, "ui/onchain.json"), JSON.stringify(out, null, 2) + "\n");
  log(`spent ${spent.toFixed(6)} OKB; wrote ui/onchain.json`);
}
