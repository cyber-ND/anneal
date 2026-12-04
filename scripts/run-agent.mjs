// ANNEAL, running unattended.
//
// This is the loop the project is actually about. It watches X Layer, feeds
// every transaction it sees to the agent, and when the agent decides its own
// policy is wrong it synthesises a better circuit, proves it over all 4,096
// inputs, and tapes it out ON ITS OWN. Nobody approves anything.
//
// Three guards stand between "autonomous" and "a bug that empties a wallet":
//
//   1. --live is required to broadcast. Without it every step runs for real
//      against the chain except the last one, which is simulated and logged.
//   2. A hard spend cap, in OKB, checked before each transaction and against
//      the running total. The default is small on purpose.
//   3. Every tape-out is simulated with eth_call first. A netlist the contract
//      would reject costs nothing to discover, and the contract's own revert
//      message is printed rather than a generic failure.
//
// The key is read from the environment and never written anywhere. See
// .env.example, and note that this repository is public.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { XLAYER, SEL, u256, call, encodeBytesArg, tapeoutFee, dryRunTapeout, rpc } from "../src/chain.mjs";
import { TSEL, balanceData } from "../src/transistors.mjs";
import { toPrivateKey, addressOf, checksum, sendTransaction, mintedTokenId } from "../src/wallet.mjs";
import { readRange, head } from "../src/feed.mjs";
import { Extractor, netBenefit, N_FEATURES } from "../src/xlayer-features.mjs";
import { Anneal } from "../src/agent.mjs";
import { decodeBody, encodeBody } from "../src/tapnet.mjs";
import { report } from "../src/cost.mjs";
import { proveSame } from "../src/verify.mjs";
import { flag as hasFlag, opt as argOpt, num as argNum, withinBudget } from "../src/guards.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const STATE = join(root, "state", "agent.json");

/* ---- arguments ---- */
const argv = process.argv.slice(2);
const flag = n => hasFlag(argv, n);
const opt = (n, d) => argOpt(argv, n, d);

let LIVE, ONCE, INTERVAL, BLOCKS, CONFIRM, MAX_SPEND, PENALTY;
try {
  LIVE = flag("--live");
  ONCE = flag("--once");
  INTERVAL = argNum(argv, "--interval", 300) * 1000;   // seconds between cycles
  BLOCKS = argNum(argv, "--blocks", 400);              // most blocks to read per cycle
  CONFIRM = argNum(argv, "--confirmations", 12);       // stay clear of the unsettled tip
  MAX_SPEND = argNum(argv, "--max-spend", 0.02);       // OKB, total, for the life of this state file
  PENALTY = argNum(argv, "--penalty", 5);
} catch (e) {
  // Refusing to start beats starting with a guard that silently does nothing.
  console.error(e.message);
  process.exit(1);
}
if (MAX_SPEND <= 0 && LIVE) { console.error("--max-spend must be positive when running --live"); process.exit(1); }

/* ---- environment ---- */
function loadEnv() {
  const f = join(root, ".env");
  if (!existsSync(f)) return;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadEnv();

// OnlyTestXLayer, open to anyone. A fresh clone has no .env, and the whole
// point of a read-only run is that it works with nothing configured.
// Darwin, chosen because it is in use (12 circuits), its creator left
// mintPrice at zero, and 979,650 of its transistors are unsold. See
// TRANSISTORS.md for why the choice of processor is about transistors and not
// about OKB.
const DEFAULT_PROCESSOR = "0xe438c515597a446f305ce52d5aa240ca00db2143";
const PROCESSOR = (opt("--processor", process.env.ANNEAL_PROCESSOR) || DEFAULT_PROCESSOR).toLowerCase();
if (!/^0x[0-9a-f]{40}$/.test(PROCESSOR)) {
  console.error(`not an address: ${PROCESSOR}. Set ANNEAL_PROCESSOR in .env or pass --processor 0x...`);
  process.exit(1);
}

let PRIV = null, ME = null;
if (process.env.ANNEAL_PRIVATE_KEY) {
  PRIV = toPrivateKey(process.env.ANNEAL_PRIVATE_KEY);
  ME = addressOf(PRIV);
  const declared = (process.env.ANNEAL_ADDRESS || "").toLowerCase();
  if (declared && declared !== ME) {
    console.error(`the key in .env controls ${checksum(ME)}, but ANNEAL_ADDRESS says ${checksum(declared)}.`);
    console.error("one of the two is wrong. Refusing to start rather than spend from an account you did not mean.");
    process.exit(1);
  }
} else if (LIVE) {
  console.error("--live needs ANNEAL_PRIVATE_KEY in .env. Nothing can be signed without it.");
  process.exit(1);
}

// A funded EOA used ONLY as the `from` of a simulation, never as a signer.
// eth_call still runs the balance check when value is attached, so simulating
// from an empty account reports OutOfFunds and tells you nothing about whether
// the netlist itself is valid. This address is the one the validation suite
// already uses for the same purpose.
const SIM_FROM = "0x571d447f4f24688ec35ccf07f1d6993655f6af15";

// Where the "is this netlist valid?" simulation is run.
//
// It is deliberately NOT the processor we publish to. tapeout() burns a
// transistor per gate before it validates anything, so simulating from an
// account with no transistors on that processor answers "you have no
// transistors" to a question about the netlist. SIM_FROM holds 99,989 on this
// one processor, which makes it the only place the question can be asked
// cleanly — and the answer carries, because every processor on X Layer runs
// the same implementation (0x977f2178…, checked by the audit).
const SHAPE_PROCESSOR = "0x839bdd6fa7a66416a609a735e11de5411b98574e";

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const okb = wei => Number(wei) / 1e18;

/* ---- state ---- */
function loadState() {
  if (!existsSync(STATE)) return null;
  try { return JSON.parse(readFileSync(STATE, "utf8")); }
  catch (e) { log("state file unreadable, starting fresh:", e.message); return null; }
}

function saveState(s) {
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, JSON.stringify(s));
}

const hexToBytes = h => Uint8Array.from((h.replace(/^0x/, "").match(/../g) || []).map(x => parseInt(x, 16)));
const bytesToHex = b => Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");

/** Pick up where the published lineage left off, so a live run continues the
 *  agent's history instead of inventing a second one beside it. */
function seedFromPublishedData() {
  const d = JSON.parse(readFileSync(join(root, "ui", "data.json"), "utf8"));
  const last = d.generations[d.generations.length - 1];
  return { netlist: last.netlist, nIn: last.nIn, nOut: last.nOut, index: last.index };
}

function restore() {
  const s = loadState();
  const seed = s ? { netlist: s.live.netlist, nIn: s.live.nIn, nOut: s.live.nOut, index: s.live.index } : seedFromPublishedData();
  const circuit = decodeBody(hexToBytes(seed.netlist), seed.nIn, seed.nOut);

  // The SAME thresholds the published benchmark uses. These used to be left at
  // the library defaults (minEvidence 200, minSupport 12, minHits 8) with the
  // bar at 0.5, which meant the agent that actually spends money ran a
  // configuration that had never been evaluated — and promoted on nearly every
  // cycle, taping out a new circuit every seven minutes on the poll timer.
  // Benchmark the thing you run.
  const agent = new Anneal(circuit, seed.nIn, {
    utility: sc => netBenefit(sc, PENALTY),
    utilityName: `net benefit per 1,000 (penalty ${PENALTY})`,
    minUtilityGain: 1.0,
    minEvidence: 3000,
    minSupport: 25,
    minHits: 10,
    minPrecision: 0.5,
    iterations: 40,
  });
  agent.generations[0].index = seed.index;

  const extractor = s && s.extractor ? Extractor.fromJSON(s.extractor) : new Extractor();
  if (s && s.evidence) for (const [input, label, t] of s.evidence) agent.store.add(input, label, t);

  return {
    agent, extractor,
    lastBlock: s ? s.lastBlock : 0,
    spent: s ? s.spent : 0,
    minted: s ? s.minted : [],
  };
}

function persist(st) {
  const live = st.agent.generations[st.agent.generations.length - 1];
  saveState({
    lastBlock: st.lastBlock,
    spent: st.spent,
    minted: st.minted,
    live: { netlist: bytesToHex(encodeBody(live.circuit)), nIn: st.agent.nIn, nOut: live.circuit.nOut, index: live.index },
    extractor: st.extractor.toJSON(),
    // The evidence IS the agent's memory. Dropping it on restart would reset
    // every rule it has earned, so it travels with the state.
    evidence: st.agent.store.rows.map(r => [r.input, r.label, r.t]),
  });
}

/* ---- taping out ---- */

/** How many transistors this account holds on a processor, or null if unreadable. */
async function transistorsHeld(processor, who) {
  try {
    let token;
    try { token = "0x" + (await call(processor, TSEL.transistors)).slice(26); }
    catch {
      const slot = await rpc("eth_getStorageAt", [processor, "0x0", "latest"]);
      if (!BigInt(slot)) return null;
      token = "0x" + slot.slice(26);
    }
    return BigInt(await call(token, balanceData(who, 0).replace(/^0x/, "")));
  } catch { return null; }
}

async function tapeOut(circuit, st) {
  const netlist = encodeBody(circuit);
  const fee = await tapeoutFee(PROCESSOR);
  const feeOKB = okb(fee);

  if (!withinBudget(st.spent, feeOKB, MAX_SPEND)) {
    log(`REFUSING to tape out: ${st.spent} + ${feeOKB} OKB against a cap of ${MAX_SPEND} OKB.`);
    return null;
  }

  // Two different questions, asked separately, because conflating them wastes
  // days: is the NETLIST valid, and can THIS ACCOUNT afford to publish it?
  const shape = await dryRunTapeout(SHAPE_PROCESSOR, netlist, circuit.nIn, circuit.nOut, SIM_FROM,
                                    await tapeoutFee(SHAPE_PROCESSOR));
  if (!shape.accepted) {
    log(`the contract rejects this netlist: ${shape.reason || "no reason given"}`);
    return null;   // a real defect: the circuit is wrong, not the wallet
  }
  log(`contract accepts the netlist (${netlist.length} bytes, fee ${feeOKB} OKB)`);

  if (ME) {
    // Transistors before OKB. tapeout() burns one ERC-1155 transistor per NAND
    // gate and does it BEFORE it looks at the fee, so a wallet short of them
    // fails with ERC1155InsufficientBalance and no hint of what is wrong. This
    // check costs one eth_call and turns a day of guessing into a sentence.
    const held = await transistorsHeld(PROCESSOR, ME);
    if (held !== null && held < BigInt(circuit.nNand)) {
      log(`the netlist is good but ${checksum(ME)} holds ${held} transistors and this circuit burns ${circuit.nNand}.`);
      log(`run: node scripts/transistors.mjs --mint --processor ${PROCESSOR} --live`);
      return { unfunded: true, transistors: true };
    }

    const mine = await dryRunTapeout(PROCESSOR, netlist, circuit.nIn, circuit.nOut, ME, fee);
    if (!mine.accepted) {
      const broke = /OutOfFunds|insufficient/i.test(mine.reason || "");
      log(broke
        ? `the netlist is good but ${checksum(ME)} cannot pay the ${feeOKB} OKB fee. Fund it and this publishes itself.`
        : `rejected for this account: ${mine.reason || "no reason given"}`);
      return { unfunded: broke };
    }
  }

  if (!LIVE) {
    log("not live, so nothing was broadcast. Re-run with --live to publish for real.");
    return { simulated: true };
  }

  const data = "0x" + SEL.tapeout + u256(0x60) + u256(circuit.nIn) + u256(circuit.nOut) + encodeBytesArg(netlist);
  const receipt = await sendTransaction({ to: PROCESSOR, data, value: fee }, PRIV, { log: m => log(m) });
  const id = mintedTokenId(receipt);

  st.spent += feeOKB + okb(BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice || 0));

  // Read it straight back and compare. A circuit that does not survive the
  // round trip is not a circuit anyone should be told exists.
  let verified = false;
  if (id !== null) {
    const back = await rpc("eth_call", [{ to: PROCESSOR, data: "0x" + SEL.netlist + u256(id) }, "latest"]);
    const h = back.replace(/^0x/, "");
    const len = parseInt(h.slice(64, 128), 16);
    const got = h.slice(128, 128 + len * 2);
    verified = got === bytesToHex(netlist);
  }

  log(`taped out as circuit #${id} in ${receipt.hash} ${verified ? "(read back byte for byte)" : "(READ-BACK MISMATCH)"}`);
  return { id, hash: receipt.hash, verified, feeOKB };
}

/* ---- one cycle ---- */
async function cycle(st) {
  const tip = await head();
  const safeTip = tip - CONFIRM;
  if (!st.lastBlock) st.lastBlock = safeTip - BLOCKS;
  if (safeTip <= st.lastBlock) { log(`no settled blocks yet (head ${tip})`); return; }

  const from = st.lastBlock + 1;
  const count = Math.min(BLOCKS, safeTip - st.lastBlock);
  const rows = await readRange(from, count);
  const obs = st.extractor.push(rows);
  st.lastBlock = from + count - 1;

  if (obs.length === 0) { log(`blocks ${from}..${st.lastBlock}: no user transactions`); persist(st); return; }

  const entry = st.agent.tick(obs);
  const bad = obs.filter(o => !o.label).length;
  // entry.generation counts generations held in memory, which resets to 1 on
  // every restart. The lineage index is what matches the circuit on chain, so
  // log that instead: "gen 1" beside circuit #8 reads like a different agent.
  const liveIndex = st.agent.generations[st.agent.generations.length - 1].index;
  log(`blocks ${from}..${st.lastBlock}: ${obs.length} txs, ${bad} reverted | seen ${entry.seen} | gen ${liveIndex} | ${entry.action}: ${entry.detail}`);

  if (entry.promoted) {
    const g = entry.promoted;
    // The agent numbers generations from the length of its own list, which
    // restarts at 1 every time the process does. The lineage is what the
    // public record says it is, so renumber from the generation we resumed at.
    const base = st.agent.generations[st.agent.generations.length - 2];
    g.index = base.index + 1;
    log(`proposing generation ${g.index}: ${g.nand} gates, depth ${g.depth}, cost ${g.cost}`);

    // The agent already proved the candidate against its truth tables. Prove it
    // again here, against the circuit it is replacing, before any money moves.
    const prev = st.agent.generations[st.agent.generations.length - 2];
    // proveSame returns { ok, checked, total, counterexamples }. An earlier
    // version read `same.same`, which does not exist, so this guard was always
    // undefined and never fired: an advertised check that did nothing, and a
    // log line that was not a measurement.
    const same = proveSame(prev.circuit, g.circuit);
    if (same.ok) {
      log(`identical to generation ${prev.index} on all ${same.total} inputs, so there is nothing to publish`);
      st.agent.generations.pop(); persist(st); return;
    }
    log(`differs from generation ${prev.index} on ${same.counterexamples.length > 0 ? "at least " + same.counterexamples.length : "some"} of ${same.total} inputs`);

    const res = await tapeOut(g.circuit, st);
    if (res && res.id !== undefined && !res.simulated && !res.unfunded) {
      st.minted.push({ generation: g.index, id: res.id, hash: res.hash, verified: res.verified, at: new Date().toISOString() });
    } else {
      // It is not on chain, so it is not the live policy. Saying otherwise on
      // the site would be the one lie this whole project exists to avoid.
      st.agent.generations.pop();
      log(res && res.unfunded
        ? "held: the policy is ready and proven, and goes out as soon as the wallet has OKB"
        : res && res.simulated
          ? "held: simulation only, so the old policy stays live"
          : "rolled back: it could not be published, so the agent keeps the old policy");
    }
  }

  persist(st);
}

/* ---- main ---- */
log(`ANNEAL runner | processor ${PROCESSOR} | ${LIVE ? "LIVE, will spend" : "simulation only"}`);
if (ME) {
  const bal = BigInt(await rpc("eth_getBalance", [ME, "latest"]));
  log(`signing as ${checksum(ME)} | balance ${okb(bal).toFixed(6)} OKB | cap ${MAX_SPEND} OKB`);
  if (LIVE && bal === 0n) { console.error("that wallet is empty. Fund it before running --live."); process.exit(1); }
} else {
  log("no key loaded: the agent will decide and simulate, but cannot publish");
}

const st = restore();
log(`resuming at block ${st.lastBlock || "(fresh)"} | ${st.agent.store.size} observations | generation ${st.agent.generations[st.agent.generations.length - 1].index} | spent ${st.spent.toFixed(6)} OKB`);

for (;;) {
  try { await cycle(st); }
  catch (e) { log("cycle failed:", e.message); }
  if (ONCE) break;
  await new Promise(r => setTimeout(r, INTERVAL));
}
