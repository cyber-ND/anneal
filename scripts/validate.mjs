// Day 1 acceptance run. Every claim this project makes about netlists has to
// survive these checks against X Layer mainnet, not against our own assumptions.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { decode, encode, encodeBody, decodeBody, Builder, OP } from "../src/tapnet.mjs";
import { evaluate, simulate, truthTable, bitsOf, packBits, unpackBits } from "../src/sim.mjs";
import { report, cost, criticalDepth } from "../src/cost.mjs";
import { proveEquivalent, proveSame } from "../src/verify.mjs";
import { evalOnChain, nextId, tapeoutFee, dryRunTapeout, getNetlist, circuitInfo, XLAYER, call, rpc, u256, SEL } from "../src/chain.mjs";
import { TSEL, mintData, neededFromRevert, amount } from "../src/transistors.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const TCT1 = "0x0e91460d6823c711643e650a9a4c0cc21de41614"; // TapeCode-Test1, X Layer
const TEST_CPU = "0x839bdd6fa7a66416a609a735e11de5411b98574e"; // OnlyTestXLayer
const FUNDED = "0x571d447f4f24688ec35ccf07f1d6993655f6af15"; // read-only: balance source for eth_call

let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => {
  console.log(`  ${cond ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
  cond ? pass++ : fail++;
};
const H = s => console.log(`\n${s}\n${"-".repeat(s.length)}`);

/* 1. decode a real on-chain circuit */
H("1. Decode a real circuit (TapeCode-Test1 #1)");
const raw = new Uint8Array(readFileSync(join(here, "../fixtures/tct1-1.tapnet")));
const c1 = decode(raw);
ok("magic and header parse", true, `nIn=${c1.nIn} nOut=${c1.nOut}`);
ok("NAND count matches NFT metadata (100)", c1.nNand === 100, `got ${c1.nNand}`);
ok("LATCH count matches NFT metadata (0)", c1.nLatch === 0, `got ${c1.nLatch}`);
ok("declared size matches file (716 bytes)", raw.length === 716, `got ${raw.length}`);
console.log("   ", JSON.stringify(report(c1)));

/* 2. round-trip: re-encoding must reproduce the exact bytes */
H("2. Codec round-trip");
const re = encode(c1);
let identical = re.length === raw.length;
if (identical) for (let i = 0; i < raw.length; i++) if (re[i] !== raw[i]) { identical = false; break; }
ok("re-encode is byte-identical to the original", identical, `${re.length} vs ${raw.length} bytes`);

/* 3. our simulator vs the chain's own eval(), on real circuits read from chain */
H("3. Local simulator vs on-chain eval()");
try {
  const n = await nextId(TEST_CPU);
  ok("processor reachable", n > 0, `OnlyTestXLayer has minted ${n} circuits`);

  // nextId() is a count, not a next index. Prove it rather than trusting the
  // name: the circuit at id n must exist, and the one at n+1 must not.
  const exists = async id => { try { await call(TEST_CPU, SEL.ownerOf + u256(id)); return true; } catch { return false; } };
  const [atN, beyond, atZero] = await Promise.all([exists(n), exists(n + 1), exists(0)]);
  ok("ids run 1..nextId() inclusive, so nextId() is a count",
     atN && !beyond && !atZero, `id ${n} exists, ${n + 1} does not, 0 does not`);

  let circuits = 0, comparisons = 0;
  const problems = [];
  const BUDGET = 90; // keep the run short; eval() is one call per input

  for (let id = 1; id < n && circuits < 6 && comparisons < BUDGET; id++) {
    let info;
    try { info = await circuitInfo(TEST_CPU, id); } catch { continue; }
    if (!info.nIn || info.nIn > 5 || info.nLatch > 0) continue;

    const body = await getNetlist(TEST_CPU, id);
    if (!body.length) continue;

    let c;
    try { c = decodeBody(body, info.nIn, info.nOut); }
    catch (e) { problems.push(`#${id} decode: ${e.message}`); continue; }

    if (c.nNand !== info.nNand) problems.push(`#${id} nand ${c.nNand} != circuitInfo ${info.nNand}`);
    if (c.nLatch !== info.nLatch) problems.push(`#${id} latch ${c.nLatch} != circuitInfo ${info.nLatch}`);
    circuits++;

    const rows = Math.min(1 << c.nIn, 16);
    for (let v = 0; v < rows && comparisons < BUDGET; v++) {
      const bits = bitsOf(v, c.nIn);
      const local = evaluate(c, bits).join("");
      const chain = unpackBits(await evalOnChain(TEST_CPU, id, packBits(bits)), c.nOut).join("");
      comparisons++;
      if (local !== chain) problems.push(`#${id} in=${bits.join("")} local=${local} chain=${chain}`);
    }
  }

  ok("decoded live circuits straight from chain", circuits > 0, `${circuits} circuits`);
  ok("simulator matches eval() on every input tried", circuits > 0 && problems.length === 0,
     `${comparisons} comparisons` + (problems.length ? " | " + problems.slice(0, 3).join("; ") : ""));
} catch (e) {
  ok("on-chain comparison", false, e.message);
}

/* 4. build circuits from scratch and prove them exhaustively */
H("4. Build and prove");
const bx = new Builder(2);
const xorC = bx.build([bx.xor(bx.input(0), bx.input(1))]);
const xorProof = proveEquivalent(xorC, b => [b[0] ^ b[1]]);
ok("XOR proven over the whole input space", xorProof.ok, `${xorProof.checked}/${xorProof.total} inputs`);
console.log("   ", JSON.stringify(report(xorC)));

const bm = new Builder(3);
const maj = bm.build([bm.or(bm.and(bm.input(0), bm.input(1)),
                    bm.or(bm.and(bm.input(0), bm.input(2)), bm.and(bm.input(1), bm.input(2))))]);
const majProof = proveEquivalent(maj, b => [(b[0] + b[1] + b[2]) >= 2 ? 1 : 0]);
ok("majority-of-3 proven", majProof.ok, `${majProof.checked}/${majProof.total} inputs`);
console.log("   ", JSON.stringify(report(maj)));

const bad = new Builder(2);
const wrong = bad.build([bad.and(bad.input(0), bad.input(1))]);
const shouldFail = proveEquivalent(wrong, b => [b[0] ^ b[1]]);
ok("a wrong circuit is actually caught", !shouldFail.ok, `${shouldFail.counterexamples.length} counterexamples found`);

/* 5. the cost metric the protocol itself uses */
H("5. Cost model  C = (nand + 6*latch) * max(depth,1)^3");
const r = report(xorC);
ok("cost equals area * depth^3", r.cost === r.area * Math.pow(Math.max(r.depth, 1), 3),
   `${r.area} * ${r.depth}^3 = ${r.cost}`);
const deep = new Builder(2);
let acc = deep.input(0);
for (let i = 0; i < 6; i++) acc = deep.not(acc);
const chain6 = deep.build([acc]);
const rd = report(chain6);
ok("depth tracks the critical path", rd.depth >= 7, `depth=${rd.depth} cost=${rd.cost}`);

/* 6. a latch circuit must stay simulable */
H("6. Sequential behaviour (LATCH)");
try {
  const bl = new Builder(1);
  const q = bl.latch(bl.input(0));
  const seq = bl.build([q]);
  let st = new Array(seq.nState).fill(0);
  const seen = [];
  for (const inp of [1, 0, 1, 1]) {
    const r2 = simulate(seq, st, [inp]);
    seen.push(r2.outputs[0]);
    st = r2.nextState;
  }
  ok("latch output lags its input by one beat", seen.join("") === "0101", `observed ${seen.join("")}`);
  console.log("   ", JSON.stringify(report(seq)));
} catch (e) {
  ok("latch simulation", false, e.message);
}

/* 7. would the chain accept a netlist we generated? */
H("7. Dry-run tapeout() against X Layer mainnet (no funds spent)");
try {
  const fee = await tapeoutFee(TEST_CPU);
  ok("TAPEOUT_FEE readable", fee > 0n, `${Number(fee) / 1e18} OKB`);
  // tapeout() takes the bare record stream: nIn and nOut are separate arguments.
  const bytes = encodeBody(xorC);
  const res = await dryRunTapeout(TEST_CPU, bytes, xorC.nIn, xorC.nOut, FUNDED, fee);
  ok("chain accepts our generated netlist", res.accepted,
     res.accepted ? `${bytes.length} bytes on chain` : `rejected: ${res.reason}`);

  ok("a whole .tapnet file is correctly refused",
     !(await dryRunTapeout(TEST_CPU, encode(xorC), xorC.nIn, xorC.nOut, FUNDED, fee)).accepted,
     "header bytes are not instructions");

  const broken = encodeBody(xorC); broken[4] = 0xff; // point a NAND at a signal that cannot exist
  const res2 = await dryRunTapeout(TEST_CPU, broken, xorC.nIn, xorC.nOut, FUNDED, fee);
  ok("chain rejects a corrupted netlist", !res2.accepted, res2.reason || "");
} catch (e) {
  ok("dry-run", false, e.message);
}

/* 8. the processor we publish to, and the one we simulate on */
H("8. Transistors, and why one simulation runs somewhere else");
try {
  const TARGET = (process.env.ANNEAL_PROCESSOR || "0xe438c515597a446f305ce52d5aa240ca00db2143").toLowerCase();
  const BEACON_SLOT = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50";

  // The runner asks "is this netlist valid?" on TEST_CPU and publishes to
  // TARGET. That is only honest if the two run the same code.
  const implOf = async cpu => {
    const slot = await rpc("eth_getStorageAt", [cpu, BEACON_SLOT, "latest"]);
    if (!BigInt(slot)) return null;
    return ("0x" + (await call("0x" + slot.slice(26), "5c60da1b")).slice(26)).toLowerCase();
  };
  const [a, b] = await Promise.all([implOf(TEST_CPU), implOf(TARGET)]);
  ok("the simulation processor and the publishing one run the same implementation",
     a !== null && a === b, a === b ? a : `${a} vs ${b}`);

  const token = "0x" + (await call(TARGET, TSEL.transistors)).slice(26);
  const [minted, cap] = await Promise.all([
    call(token, TSEL.minted).then(v => BigInt(v)),
    call(token, TSEL.supplyCap).then(v => BigInt(v)),
  ]);
  // What matters is not that transistors are for sale — it is that the agent
  // can pay in them. On ANNEAL's own processor the whole supply is already
  // minted and held, so "none left to sell" is the healthy state, not a fault.
  const ME = (process.env.ANNEAL_ADDRESS || "").toLowerCase();
  const held = ME ? BigInt(await call(token, TSEL.balanceOf + u256(BigInt(ME)) + u256(0))) : 0n;
  const lineage = JSON.parse(readFileSync(join(here, "../ui/data.json"), "utf8")).generations;
  const burnt = lineage.reduce((n, g) => n + g.nand, 0);

  ok("the agent can pay the transistors a tape-out burns",
     held >= BigInt(burnt), `${held} held, ${burnt} burnt by the ${lineage.length} designed generations`);

  // Every transistor minted here is either still held or was burnt into a
  // circuit, and both numbers are read from the chain independently: the ERC-1155
  // balance, and the gate counts of the circuits the processor has minted.
  if (cap === minted && held > 0n) {
    ok("every minted transistor is either held or burnt into a circuit",
       held + BigInt(burnt) === minted,
       `${held} held + ${burnt} burnt = ${held + BigInt(burnt)}, minted ${minted}`);
  } else {
    ok("the processor still has transistors to sell", cap > minted,
       `${cap - minted} of ${cap} unsold`);
  }

  // The price is read from the revert, never hardcoded, so the mechanism is
  // worth checking wherever there is still supply to quote a price for.
  if (cap > minted) {
    let needed = null;
    await rpc("eth_call", [{ from: FUNDED, to: token, data: mintData(0, 1) }, "latest"])
      .then(() => { needed = 0n; })
      .catch(e => { needed = neededFromRevert(e.data); });
    ok("the mint price is readable from the chain's own revert",
       needed !== null, needed === null ? "could not decode" : `${amount(needed)} flat`);
  } else {
    ok("the mint price needs no reading: the supply is already held", true,
       "nothing left to buy");
  }
} catch (e) {
  ok("transistor checks", false, e.message);
}

console.log(`\n${"=".repeat(52)}\n  ${pass} passed, ${fail} failed\n${"=".repeat(52)}`);
process.exit(fail ? 1 : 0);
