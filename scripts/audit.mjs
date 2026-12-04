// Audit. Not a demo: this goes looking for things that are wrong.
//
// Priority is on code that has never been exercised by the other scripts,
// especially the hand-written ABI encoders, the emitter's edge cases, and the
// claim that the browser bundle behaves like the modules it was built from.
import { readFileSync } from "node:fs";
import * as T from "../src/tapnet.mjs";
import { OP } from "../src/tapnet.mjs";
import { simulate, evaluate, bitsOf } from "../src/sim.mjs";
import { report, cost, criticalDepth, area } from "../src/cost.mjs";
import { proveEquivalent, proveSame } from "../src/verify.mjs";
import { IR, rng } from "../src/ir.mjs";
import { tableFrom } from "../src/boolean.mjs";
import { search, searchIter, matches } from "../src/search.mjs";
import { EvidenceStore } from "../src/evidence.mjs";
import { induce } from "../src/induce.mjs";
import { extract, Extractor, netBenefit, N_FEATURES } from "../src/xlayer-features.mjs";
import { keccak256, keccakHex, utf8 } from "../src/keccak.mjs";
import { encode as rlp, toMinimal } from "../src/rlp.mjs";
import { toPrivateKey, addressOf, checksum, signTransaction, TRANSFER_TOPIC } from "../src/wallet.mjs";
import { flag as gFlag, opt as gOpt, num as gNum, withinBudget } from "../src/guards.mjs";
import { encodeBytesArg, decodeBytesReturn, u256 } from "../src/chain.mjs";
import { createCPUData, mintData, approveData, allowanceData, neededFromRevert, shortfallKind, amount, PAYMENT, TSEL } from "../src/transistors.mjs";
import { encodeSend, endpointId } from "./announce.mjs";
import { encodePutFile, encodeAppend, encodeFallback } from "./deweb-publish.mjs";

let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => { console.log(`  ${cond ? "pass" : "FAIL"}  ${name}${detail ? "   " + detail : ""}`); cond ? pass++ : fail++; };
const H = t => console.log(`\n${t}\n${"-".repeat(t.length)}`);

/* ---------- 1. the emitter's edge cases ---------- */
H("1. Emitter: outputs must be the last signals, in order");
{
  // an output that is a constant
  let ir = new IR(2);
  let c = ir.emit([ir.ONE, ir.ZERO]);
  let r = evaluate(c, [0, 0]);
  ok("constant outputs survive emission", r[0] === 1 && r[1] === 0, `got ${r}`);

  // an output that is a bare input
  ir = new IR(2);
  c = ir.emit([ir.input(1), ir.input(0)]);
  ok("inputs can be outputs, in the right order",
     evaluate(c, [0, 1]).join("") === "10" && evaluate(c, [1, 0]).join("") === "01");

  // the same node used as two outputs
  ir = new IR(2);
  let x = ir.and(ir.input(0), ir.input(1));
  c = ir.emit([x, x]);
  ok("a node used twice as an output is buffered",
     evaluate(c, [1, 1]).join("") === "11" && evaluate(c, [1, 0]).join("") === "00");

  // an output that another output depends on
  ir = new IR(2);
  let a = ir.and(ir.input(0), ir.input(1));
  let b = ir.not(a);
  c = ir.emit([a, b]);
  ok("an output feeding another output still lands in its slot",
     evaluate(c, [1, 1]).join("") === "10" && evaluate(c, [0, 1]).join("") === "01");

  // many outputs at once
  ir = new IR(3);
  c = ir.emit([ir.input(0), ir.and(ir.input(1), ir.input(2)), ir.ONE, ir.xor(ir.input(0), ir.input(1))]);
  // [i0, i1&i2, 1, i0^i1]
  ok("four mixed outputs keep their order",
     evaluate(c, [1, 1, 1]).join("") === "1110" && evaluate(c, [0, 1, 0]).join("") === "0011",
     evaluate(c, [1, 1, 1]).join("") + " / " + evaluate(c, [0, 1, 0]).join(""));
}

/* ---------- 2. codec ---------- */
H("2. Codec");
{
  const ir = new IR(3);
  const c = ir.emit([ir.xor(ir.input(0), ir.and(ir.input(1), ir.input(2)))]);
  const file = T.encode(c), body = T.encodeBody(c);
  ok("file is the body plus a 16-byte header", file.length === body.length + 16);
  const back = T.decode(file);
  ok("file round-trips", back.nIn === c.nIn && back.nOut === c.nOut && back.nNand === c.nNand);
  ok("decoded circuit computes the same function", proveSame(c, back).ok);

  const b2 = T.decodeBody(body, c.nIn, c.nOut);
  ok("body round-trips given its pin counts", proveSame(c, b2).ok);

  let threw = false;
  try { T.decodeBody(Uint8Array.from([0x09, 0, 0, 0]), 2, 1); } catch { threw = true; }
  ok("an unknown opcode is rejected", threw);

  threw = false;
  try { T.decodeBody(Uint8Array.from([0x00, 0, 0, 99, 0, 0, 1]), 2, 1); } catch { threw = true; }
  ok("a NAND referencing a later signal is rejected", threw);
}

/* ---------- 3. latches ---------- */
H("3. Sequential circuits");
{
  // IR is combinational by design: emit() only ever produces NAND records, and
  // every synthesis strategy is combinational. Sequential circuits are built
  // with tapnet's Builder, which is what this checks.
  const ir = new T.Builder(1);
  const q = ir.latch(ir.input(0));
  const c = ir.build([q]);
  ok("a latch is counted as state", c.nState === 1 && c.nLatch === 1);
  let st = new Array(c.nState).fill(0);
  const seen = [];
  for (const v of [1, 0, 1, 1, 0]) { const r = simulate(c, st, [v]); seen.push(r.outputs[0]); st = r.nextState; }
  ok("output lags input by exactly one beat", seen.join("") === "01011", `got ${seen.join("")}`);

  let threw = false;
  try { evaluate(c, [1]); } catch { threw = true; }
  ok("evaluate() refuses a circuit with state", threw);
  ok("a latch costs lambda in area", area(c) === c.nNand + 6 * c.nLatch);
  const combi = new IR(1);
  ok("IR is combinational only, by design",
     typeof combi.latch === "undefined" && combi.emit([combi.input(0)]).gates.every(g => g.op === OP.NAND));
}

/* ---------- 4. cost ---------- */
H("4. Cost model");
{
  const ir = new IR(2);
  let acc = ir.input(0);
  for (let i = 0; i < 5; i++) acc = ir.not(ir.nand(acc, ir.input(1)));
  const c = ir.emit([acc]);
  const r = report(c);
  ok("cost is area times depth cubed", r.cost === r.area * Math.pow(Math.max(r.depth, 1), 3), `${r.area}*${r.depth}^3=${r.cost}`);
  ok("depth of a deep chain exceeds depth of a shallow one", r.depth > report(new IR(2).emit([0])).depth);
}

/* ---------- 5. verification actually catches errors ---------- */
H("5. Verification");
{
  const ir = new IR(3);
  const c = ir.emit([ir.or(ir.input(0), ir.and(ir.input(1), ir.input(2)))]);
  ok("a correct circuit is proven", proveEquivalent(c, b => [b[0] || (b[1] && b[2]) ? 1 : 0]).ok);
  const bad = proveEquivalent(c, b => [b[0] && b[1] ? 1 : 0]);
  ok("a wrong reference is caught with counterexamples", !bad.ok && bad.counterexamples.length > 0);
  ok("the whole input space is covered", bad.checked === 8 && bad.total === 8);
}

/* ---------- 6. search ---------- */
H("6. Search");
{
  const t = tableFrom(5, b => b.reduce((a, x) => a ^ x, 0));
  const a = search([t], 5, { iterations: 12, seed: 4 });
  const b = search([t], 5, { iterations: 12, seed: 4 });
  ok("the same seed gives the same answer", a.best.cost === b.best.cost && a.best.strategy === b.best.strategy);
  ok("the winner is verified against the table", matches(a.best.circuit, [t], 5));

  let steps = 0, lastResult = null;
  for (const s of searchIter([t], 5, { iterations: 12, seed: 4 })) { steps++; lastResult = s.result; }
  ok("the generator and the wrapper agree", lastResult.best.cost === a.best.cost, `${lastResult.best.cost} vs ${a.best.cost}`);
  ok("the generator yields once per surviving candidate", steps === a.history.length, `${steps} vs ${a.history.length}`);
  // With 12 iterations and 6 arms every arm gets its one trial plus one more,
  // so adaptivity only shows once there is budget left to allocate.
  const long = search([t], 5, { iterations: 48, seed: 4 });
  ok("the bandit concentrates its budget once it has one",
     Math.max(...long.arms.map(x => x.pulls)) >= 3 * Math.min(...long.arms.map(x => x.pulls)),
     long.arms.map(x => x.pulls).join(","));
}

/* ---------- 7. weighted evidence ---------- */
H("7. Weighted evidence equals counted evidence");
{
  const rows = readFileSync(new URL("../fixtures/xlayer-txs.jsonl", import.meta.url).pathname, "utf8")
    .split("\n").filter(Boolean).map(l => JSON.parse(l));
  const data = extract(rows);
  const ir = new IR(N_FEATURES), base = ir.emit([ir.ONE]);

  const full = new EvidenceStore(N_FEATURES);
  for (const d of data) full.add(d.input, d.label);

  const h = new Map();
  for (const d of data) { const e = h.get(d.input) || [0, 0]; e[0]++; if (!d.label) e[1]++; h.set(d.input, e); }
  const w = new EvidenceStore(N_FEATURES);
  w.rows = [];
  for (const [input, [n, bad]] of h) {
    if (bad) w.rows.push({ input, label: 0, w: bad });
    if (n - bad) w.rows.push({ input, label: 1, w: n - bad });
  }

  const opts = { minSupport: 25, minHits: 10, minPrecision: 0.5 };
  const A = induce(base, full, opts), B = induce(base, w, opts);
  const key = r => r.target + ":" + r.lits.map(l => l.join("")).sort().join(",");
  ok("same rules from 36,320 rows and from 105", JSON.stringify(A.rules.map(key)) === JSON.stringify(B.rules.map(key)));
  ok("same target policy", Buffer.compare(Buffer.from(A.table), Buffer.from(B.table)) === 0);
  ok("same score", JSON.stringify(full.score(base)) === JSON.stringify(w.score(base)));
  ok("the histogram really is smaller", w.rows.length < full.rows.length / 100, `${w.rows.length} vs ${full.rows.length}`);
}

/* ---------- 8. features never look ahead ---------- */
H("8. Causality");
{
  const rows = readFileSync(new URL("../fixtures/xlayer-txs.jsonl", import.meta.url).pathname, "utf8")
    .split("\n").filter(Boolean).map(l => JSON.parse(l));
  const full = extract(rows);
  const prefix = extract(rows.slice(0, 4000));
  let same = true;
  for (let i = 0; i < 4000; i++) if (prefix[i].input !== full[i].input) { same = false; break; }
  ok("a prefix computes identical features", same);
  const tampered = extract(rows.map(r => ({ ...r, gasUsed: 123456789 })));
  ok("receipt fields never reach the features", tampered.every((d, i) => d.input === full[i].input));
}

/* ---------- 9. hand-written ABI encoders ---------- */
H("9. ABI encoding");
{
  // eval(uint256,bytes) argument encoding, decoded back by hand
  const payload = Uint8Array.from([0xde, 0xad, 0xbe, 0xef]);
  const enc = encodeBytesArg(payload);
  ok("bytes length prefix is right", parseInt(enc.slice(0, 64), 16) === 4);
  ok("bytes body is padded to a whole word", enc.length === 64 + 64);
  const round = decodeBytesReturn("0x" + u256(32) + enc);
  ok("bytes survive a round trip", Buffer.compare(Buffer.from(round), Buffer.from(payload)) === 0);

  const empty = decodeBytesReturn("0x" + u256(32) + u256(0));
  ok("empty bytes decode to empty", empty.length === 0);

  // endpoint id: 4 zero bytes, chain id in 8, address in 20
  const ep = endpointId(196, "0x1f09daefa827f02cbb40967cc91b259763760761");
  ok("endpoint id is 32 bytes", ep.length === 66, ep);
  ok("endpoint id carries the chain", ep.slice(10, 26) === "00000000000000c4", ep.slice(10, 26));
  ok("endpoint id carries the container", ep.slice(26) === "1f09daefa827f02cbb40967cc91b259763760761");

  // send(...) calldata: fixed head then the tail
  const tx = encodeSend({ circuits: "0x1f09daefa827f02cbb40967cc91b259763760761", tokenId: 7, to: ep, payload: "hi" });
  const d = tx.data.slice(2);
  ok("send selector is first", d.slice(0, 8) === "a181b579");
  ok("tokenId lands in word 2", parseInt(d.slice(8 + 64, 8 + 128), 16) === 7);
  const word = i => d.slice(8 + i * 64, 8 + (i + 1) * 64);   // head is 5 words, tail follows
  ok("payload offset points past the head", parseInt(word(4), 16) === 160, word(4));
  ok("payload length is right", parseInt(word(5), 16) === 2);
  ok("payload bytes are right", word(6).slice(0, 4) === Buffer.from("hi").toString("hex"));
  ok("endpoint lands in word 2", "0x" + word(2) === ep);
  ok("calldata is a whole number of words", (d.length - 8) % 64 === 0, `${d.length - 8}`);
}

/* ---------- 9b. the encoder that actually spends money ---------- */
H("9b. DeWEB putFile encoding");
{
  const container = "0x1f09daefa827f02cbb40967cc91b259763760761";
  const sha = "0x" + "ab".repeat(32);
  const data = Buffer.from("<!doctype html>");
  const hexs = encodePutFile(container, "/index.html", "text/html", sha, data);
  const w = i => hexs.slice(8 + i * 64, 8 + (i + 1) * 64);
  ok("putFile selector", hexs.slice(0, 8) === "fab2ed82");
  ok("container in word 0", w(0).endsWith(container.slice(2)));
  ok("sha256 sits in word 3 as a bytes32", w(3) === sha.slice(2));
  const offPath = parseInt(w(1), 16), offType = parseInt(w(2), 16), offData = parseInt(w(4), 16);
  ok("path offset is past the 5-word head", offPath === 160, String(offPath));
  ok("offsets increase", offType > offPath && offData > offType, `${offPath}/${offType}/${offData}`);
  const at = off => hexs.slice(8 + off * 2, 8 + off * 2 + 64);
  ok("path length decodes", parseInt(at(offPath), 16) === "/index.html".length);
  ok("content type length decodes", parseInt(at(offType), 16) === "text/html".length);
  ok("data length decodes", parseInt(at(offData), 16) === data.length);
  const back = Buffer.from(hexs.slice(8 + (offData + 32) * 2, 8 + (offData + 32) * 2 + data.length * 2), "hex");
  ok("data bytes survive", Buffer.compare(back, data) === 0, back.toString());
  ok("calldata is whole words", (hexs.length - 8) % 64 === 0);

  const ap = encodeAppend(container, "/index.html", 1, data);
  ok("appendChunk selector", ap.slice(0, 8) === "e2b51347");
  ok("appendChunk index is word 2", parseInt(ap.slice(8 + 128, 8 + 192), 16) === 1);
  ok("fallback selector", encodeFallback(container, "/index.html").slice(0, 8) === "4dc21ad0");
}

/* ---------- 10. the browser bundle matches the modules ---------- */
H("10. Browser bundle parity");
{
  const page = readFileSync(new URL("../ui/index.html", import.meta.url).pathname, "utf8");
  const m = page.match(/<script id="anneal-engine">([\s\S]*?)<\/script>/);
  ok("the page carries an engine bundle", !!m);
  if (m) {
    const g = { window: {} };
    new Function("window", m[1])(g.window);
    const E = g.window.ENGINE;
    ok("the bundle exports the engine", !!E && typeof E.searchIter === "function");

    const t = tableFrom(5, b => b.reduce((a, x) => a ^ x, 0));
    const mine = search([t], 5, { iterations: 12, seed: 4 });
    let theirs = null;
    for (const s of E.searchIter([t], 5, { iterations: 12, seed: 4 })) theirs = s.result;
    ok("bundle and modules find the same circuit", theirs.best.cost === mine.best.cost, `${theirs.best.cost} vs ${mine.best.cost}`);

    const data = JSON.parse(readFileSync(new URL("../ui/data.json", import.meta.url).pathname, "utf8"));
    const g3 = data.generations[data.generations.length - 1];
    const bytes = Uint8Array.from(g3.netlist.match(/../g).map(x => parseInt(x, 16)));
    const c = E.decodeBody(bytes, g3.nIn, g3.nOut);
    ok("bundle decodes the shipped netlist", c.nNand === g3.nand && E.criticalDepth(c) === g3.depth);

    let hsh = 0x811c9dc5 >>> 0;
    for (let i = 0; i < (1 << g3.nIn); i++) { hsh ^= E.evaluate(c, E.bitsOf(i, g3.nIn))[0]; hsh = Math.imul(hsh, 0x01000193) >>> 0; }
    ok("bundle reproduces the shipped truth digest", hsh === g3.digest, `${hsh} vs ${g3.digest}`);
  }
}

/* ---------- 11. shipped data is self-consistent ---------- */
H("11. Shipped data");
{
  const data = JSON.parse(readFileSync(new URL("../ui/data.json", import.meta.url).pathname, "utf8"));
  const totals = data.hist.reduce((a, h) => [a[0] + h[1], a[1] + h[2]], [0, 0]);
  ok("histogram totals match the dataset", totals[0] === data.dataset.transactions && totals[1] === data.dataset.reverts,
     `${totals[0]}/${totals[1]} vs ${data.dataset.transactions}/${data.dataset.reverts}`);
  ok("every generation carries a netlist", data.generations.every(g => g.netlist && g.netlist.length % 2 === 0));
  ok("netlist byte counts agree", data.generations.every(g => g.netlist.length / 2 === g.bytes));
  ok("the stream only references known patterns", data.stream.every(s => s.i >= 0 && s.i < (1 << data.features.length)));
  ok("search trace is populated", data.search.length > 0 && data.search.every(s => s.a > 0 && s.d > 0));
  ok("catch rate matches the counts", Math.abs(data.final.caught / data.final.reverts * 100 - data.final.catchRate) < 0.05);
}

/* ---------- 12. what the page renders ----------
   The audit used to stop at the engine and the data, so it never noticed that
   every operand in the diff view rendered as "step NaN": the page read a field
   the engine did not set. These checks follow the values all the way to the
   strings a reader actually sees. */
H("12. Rendered output");
{
  const data = JSON.parse(readFileSync(new URL("../ui/data.json", import.meta.url).pathname, "utf8"));
  const page = readFileSync(new URL("../ui/app.html", import.meta.url).pathname, "utf8");

  const decoded = data.generations.map(g =>
    T.decodeBody(Uint8Array.from(g.netlist.match(/../g).map(x => parseInt(x, 16))), g.nIn, g.nOut));

  ok("every circuit exposes base", decoded.every(c => Number.isInteger(c.base)));
  ok("base is where the gates start", decoded.every(c => c.base === 2 + c.nIn));

  const rendered = decoded.map(c => T.netlistLines(c, data.features));
  const flat = rendered.flat();
  ok("no line renders NaN", !flat.some(l => l.includes("NaN")), flat.find(l => l.includes("NaN")) || "");
  ok("no line renders undefined", !flat.some(l => l.includes("undefined")));
  ok("a line exists per gate", rendered.every((ls, i) => ls.length === decoded[i].gates.length));
  ok("feature names reach the output", flat.some(l => data.features.some(f => l.includes(f))),
     flat.find(l => data.features.some(f => l.includes(f))) || "");

  // Every field the page reads off a circuit must actually be set by the engine.
  // This is the check that would have caught the NaN before it shipped.
  const fields = [...new Set([...page.matchAll(/\.circuit\.(\w+)/g)].map(m => m[1]))];
  const sample = decoded[decoded.length - 1];
  const missing = fields.filter(f => sample[f] === undefined);
  ok(`the engine sets every circuit field the page reads (${fields.length} fields)`,
     missing.length === 0, missing.length ? "missing: " + missing.join(", ") : fields.join(", "));

  // The die separates inputs from gates by that same boundary.
  ok("inputs sort below gates", sample.base > 2 && sample.nSignals > sample.base);
}

/* ---------- 13. the signing stack ----------
   This is the only code in the project that can move money, and a fault in it
   is not a wrong answer on a screen: it is a transaction that cannot be
   recalled. Every piece is checked against a published vector, never against
   its own output. */
H("13. Hashing, encoding and signing, against published vectors");
{
  // keccak256 is NOT sha3-256. Node ships the latter; using it would produce
  // hashes that look plausible and verify nowhere.
  const vectors = [
    ["", "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"],
    ["abc", "4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45"],
    ["hello", "1c8aff950685c2ed4bc3174f3472287b56d9517b9c948127319a09a7a36deac8"],
  ];
  ok("keccak256 matches its published vectors",
     vectors.every(([m, h]) => keccakHex(utf8(m)) === h));

  // Independent confirmation of the selectors: these were originally read off
  // the live contracts, and are now re-derived from the signatures by hash.
  const sels = { "tapeout(bytes,uint32,uint32)": "7bd3ac1d", "nextId()": "61b8ce8c",
                 "TAPEOUT_FEE()": "adfb2b69", "eval(uint256,bytes)": "934d06ea",
                 "ownerOf(uint256)": "6352211e" };
  const derived = Object.entries(sels).filter(([sig, want]) => keccakHex(utf8(sig)).slice(0, 8) === want);
  ok(`every on-chain selector re-derives from its signature (${derived.length}/5)`, derived.length === 5);

  ok("the ERC-721 Transfer topic is right",
     TRANSFER_TOPIC === "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef");

  // RLP: zero is the EMPTY string, not 0x00. Encoding it as a byte yields a
  // transaction that is well formed, hashes differently, and is simply rejected.
  ok("RLP encodes zero as the empty string", toMinimal(0).length === 0);
  ok("RLP integers carry no leading zero", toMinimal(1024)[0] === 4 && toMinimal(1024).length === 2);
  ok("RLP short list framing", rlp([Uint8Array.of(1), Uint8Array.of(2)])[0] === 0xc2);
  {
    // The long-form threshold: 55 bytes is short, 56 is long.
    const short = rlp(new Uint8Array(55)), long = rlp(new Uint8Array(56));
    ok("RLP switches to long form at 56 bytes", short[0] === 0x80 + 55 && long[0] === 0xb8 && long[1] === 56);
  }

  // Two address vectors. The second is the smallest valid key, which catches
  // any padding fault in the public-key derivation.
  const k46 = toPrivateKey("0x" + "46".repeat(32));
  ok("address derives from a key", addressOf(k46) === "0x9d8a62f656a8d1615c1294fd71e9cfb3e4855a4f");
  ok("address derives for key = 1",
     addressOf(toPrivateKey("0x" + "00".repeat(31) + "01")) === "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf");
  ok("EIP-55 checksum casing", checksum("0x9d8a62f656a8d1615c1294fd71e9cfb3e4855a4f") === "0x9d8A62f656a8d1615C1294fd71e9CFb3E4855A4F");

  // The whole stack at once: the signed transaction published in EIP-155.
  // Matching it byte for byte exercises keccak, RLP, the curve, the RFC 6979
  // nonce, the low-s rule and the v encoding together. Nothing short of all of
  // them being right produces this string.
  const signed = signTransaction({
    nonce: 9, gasPrice: 20000000000n, gas: 21000,
    to: "0x3535353535353535353535353535353535353535",
    value: 1000000000000000000n, data: "0x",
  }, k46, 1);
  ok("the EIP-155 reference transaction signs byte for byte",
     signed.raw === "0xf86c098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a7640000" +
                    "8025a028ef61340bd939bc2195fe537567866003e1a15d3c71ff63e1590620aa636276" +
                    "a067cbe9d8997f761aecb703304b3800ccf555c9f3dc64214b297fb1966a3b6d83");
  ok("v carries the chain id", signed.v === 37n);

  // Deterministic nonces: the same key and message must always give the same
  // signature. A nonce that varies would mean it is coming from somewhere it
  // should not, and a repeated one across different messages leaks the key.
  const again = signTransaction({ nonce: 9, gasPrice: 20000000000n, gas: 21000, to: "0x3535353535353535353535353535353535353535", value: 1000000000000000000n, data: "0x" }, k46, 1);
  ok("signing is deterministic", again.raw === signed.raw);

  const other = signTransaction({ nonce: 10, gasPrice: 20000000000n, gas: 21000, to: "0x3535353535353535353535353535353535353535", value: 1000000000000000000n, data: "0x" }, k46, 1);
  ok("a different message gives a different nonce", other.r !== signed.r);

  // s must sit in the lower half of the curve order. Both s and N-s verify, so
  // a chain accepting either would let one transaction have two hashes.
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  ok("s is canonical (lower half of the order)", signed.s <= N / 2n && other.s <= N / 2n);

  // A chain id in the payload is what stops an X Layer signature being replayed
  // on Base, which runs the same contracts at the same addresses.
  ok("the same transaction signs differently per chain",
     signTransaction({ nonce: 9, gasPrice: 20000000000n, gas: 21000, to: "0x3535353535353535353535353535353535353535", value: 1000000000000000000n, data: "0x" }, k46, 196).raw !== signed.raw);

  // Keys that cannot be valid must be refused loudly, not used.
  const refuses = [["", "empty"], ["0x00", "too short"], ["0x" + "00".repeat(32), "zero"],
                   ["0x" + "ff".repeat(32), "above the curve order"], ["0xzz" + "00".repeat(31), "not hex"]];
  ok(`invalid private keys are refused (${refuses.length} forms)`,
     refuses.every(([k]) => { try { toPrivateKey(k); return false; } catch { return true; } }));
}

/* ---------- 14. the live extractor keeps its memory ---------- */
H("14. The stateful extractor matches the one-shot path");
{
  const rows = readFileSync(new URL("../fixtures/xlayer-txs.jsonl", import.meta.url), "utf8")
    .trim().split("\n").slice(0, 6000).map(l => JSON.parse(l));

  const oneShot = extract(rows);
  const live = new Extractor();
  let batched = [];
  for (let i = 0; i < rows.length; i += 500) batched = batched.concat(live.push(rows.slice(i, i + 500)));

  // A live agent sees traffic in batches minutes apart. If batching changed
  // what it sees, every offline result would be a result about a different
  // agent than the one that actually runs.
  ok("batched observations equal the one-shot pass",
     batched.length === oneShot.length && batched.every((o, i) => o.input === oneShot[i].input && o.label === oneShot[i].label));

  const resumed = Extractor.fromJSON(JSON.parse(JSON.stringify(live.toJSON())));
  const more = rows.slice(0, 200);
  ok("history survives a restart",
     JSON.stringify(resumed.push(more).map(o => o.input)) === JSON.stringify(Extractor.fromJSON(live.toJSON()).push(more).map(o => o.input)));

  // Restarting with no memory is the failure this is guarding against: the
  // counters are what make "this contract has reverted before" possible.
  const amnesiac = new Extractor().push(more).map(o => o.input);
  ok("a forgetful extractor really would decide differently",
     JSON.stringify(amnesiac) !== JSON.stringify(resumed.push(more).map(o => o.input)));
}

/* ---------- 15. the guards on the money path ----------
   This section exists because an outside review found two defects here and the
   suite had nothing to say about either: the only untested file in the project
   was the only one that decides whether to spend. */
H("15. The guards that stand between the agent and a drained wallet");
{
  // A flag in position 0 is a real position. Testing `i > 0` silently ignored
  // it and used the default: asking for a cap of 0.0001 quietly gave you 0.02.
  ok("a flag given first is not ignored", gNum(["--max-spend", "0.0001", "--live"], "--max-spend", 0.02) === 0.0001);
  ok("a flag given later still works", gNum(["--live", "--max-spend", "0.0001"], "--max-spend", 0.02) === 0.0001);
  ok("an absent flag falls back", gNum(["--live"], "--max-spend", 0.02) === 0.02);

  // Number("abc") is NaN and every comparison with NaN is false, so a typo did
  // not just get ignored, it switched the cap off completely.
  let threw = false;
  try { gNum(["--max-spend", "abc"], "--max-spend", 0.02); } catch { threw = true; }
  ok("a non-numeric value is refused, not turned into NaN", threw);

  // `--live --max-spend` with nothing after it must not read "--live" as a value.
  ok("a missing value falls back rather than eating the next flag",
     gOpt(["--max-spend", "--live"], "--max-spend", "0.02") === "0.02");
  ok("flag detection works", gFlag(["--once", "--live"], "--live") && !gFlag(["--once"], "--live"));

  // The budget test must FAIL CLOSED. Written as `spent + fee > cap` it returns
  // false for any NaN operand, which permits the spend.
  ok("budget allows a spend inside the cap", withinBudget(0.001, 0.0013, 0.02));
  ok("budget refuses a spend over the cap", !withinBudget(0.0199, 0.0013, 0.02));
  ok("budget refuses when the cap is NaN", !withinBudget(0.13, 0.0013, NaN));
  ok("budget refuses when the running total is NaN", !withinBudget(NaN, 0.0013, 0.02));
  ok("budget refuses when the fee is NaN", !withinBudget(0.001, NaN, 0.02));
  ok("budget refuses a negative cap", !withinBudget(0, 0.0013, -1));

  // proveSame's shape, pinned. The runner's difference check read `same.same`,
  // a key that has never existed, so an advertised guard was always undefined.
  const bx = new (await import("../src/tapnet.mjs")).Builder(3);
  const same1 = bx.build([bx.and(bx.input(0), bx.input(1))]);
  const by = new (await import("../src/tapnet.mjs")).Builder(3);
  const same2 = by.build([by.and(by.input(1), by.input(0))]);
  const bz = new (await import("../src/tapnet.mjs")).Builder(3);
  const other = bz.build([bz.or(bz.input(0), bz.input(1))]);

  const r1 = proveSame(same1, same2), r2 = proveSame(same1, other);
  ok("proveSame reports equivalence through .ok", r1.ok === true && r2.ok === false);
  ok("proveSame has no .same key, so nothing may read one",
     !("same" in r1), "the runner's guard used to test exactly this");
  ok("proveSame names a counterexample when they differ", r2.counterexamples.length > 0);
  ok("proveSame checks the whole input space", r1.total === 8 && r1.checked === 8);
}

/* ---------- 16. nothing that can sign may reach a build artefact ---------- */
H("16. A key cannot leak through the image");
{
  const di = readFileSync(new URL("../.dockerignore", import.meta.url), "utf8");
  const gi = readFileSync(new URL("../.gitignore", import.meta.url), "utf8");
  const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");

  // The Dockerfile copies the whole tree. RUNNING.md tells the operator to put
  // a key in .env and then build an image, so without this the key ends up in
  // a distributable layer that --env-file at run time cannot undo.
  const copiesAll = /COPY\s+\.\s+\./.test(dockerfile);
  const secrets = [".env", "*.key", "*.pem", "keystore/", "wallet.json", "secrets/"];
  // Whole lines, not substrings. Written as `.includes(".env")` this passed
  // even with the .env line deleted, because the file still contained ".env.*".
  // A test that cannot fail is worse than no test: it reports safety it has
  // not checked. Found by deleting the line and watching it pass anyway.
  const lines = t => t.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#"));
  const diLines = lines(di), giLines = lines(gi);
  const missingFromDocker = secrets.filter(x => !diLines.includes(x));
  ok(`.dockerignore excludes everything that can sign (${secrets.length} patterns)`,
     !copiesAll || missingFromDocker.length === 0,
     missingFromDocker.length ? "MISSING: " + missingFromDocker.join(", ") : "");

  const missingFromGit = secrets.filter(x => !giLines.includes(x));
  ok("gitignore excludes everything that can sign", missingFromGit.length === 0,
     missingFromGit.length ? "MISSING: " + missingFromGit.join(", ") : "");
  ok(".env.example carries no actual key",
     /ANNEAL_PRIVATE_KEY=\s*$/m.test(readFileSync(new URL("../.env.example", import.meta.url), "utf8")));
}

/* ---------- 17. the engine is portable, and the signer never ships ---------- */
H("17. What goes to the browser, and what must not");
{
  const build = readFileSync(new URL("./build-ui.mjs", import.meta.url), "utf8");
  const listed = (build.match(/const MODULES = \[([\s\S]*?)\]/) || [, ""])[1];
  const bundled = [...listed.matchAll(/"([^"]+\.mjs)"/g)].map(m => m[1]);

  // The README says the engine runs unchanged in Node and the browser. That is
  // only true if nothing in it reaches for a Node builtin, and it was claimed
  // to be "enforced by the fact that the page bundles it" — which enforces
  // nothing, because the page bundles 11 of 18 modules. So enforce it here.
  const impure = bundled.filter(m =>
    /from\s+["']node:/.test(readFileSync(new URL("../src/" + m, import.meta.url), "utf8")));
  ok(`every bundled module is free of node: imports (${bundled.length} modules)`,
     impure.length === 0, impure.length ? "NOT PORTABLE: " + impure.join(", ") : bundled.join(", "));

  // And the other direction, which matters more: the page is served to the
  // public, so nothing capable of producing a signature may be inside it.
  const page = readFileSync(new URL("../ui/index.html", import.meta.url), "utf8");
  const forbidden = ["secp256k1", "createHmac", "signTransaction", "toPrivateKey", "ANNEAL_PRIVATE_KEY", "eth_sendRawTransaction"];
  const leaked = forbidden.filter(x => page.includes(x));
  ok(`the published page contains nothing that can sign (${forbidden.length} markers)`,
     leaked.length === 0, leaked.length ? "LEAKED: " + leaked.join(", ") : "");

  // Pin counts that are not integers must be refused, not propagated. NaN
  // slipped through every range check and produced a circuit with nSignals NaN.
  const junkPins = [[NaN, 1], [1, NaN], [1.5, 1], [1, 0], [-1, 1], [Infinity, 1]];
  ok(`non-integer or out-of-range pin counts are refused (${junkPins.length} forms)`,
     junkPins.every(([i, o]) => { try { T.decodeBody(new Uint8Array(0), i, o); return false; } catch { return true; } }));

  const signers = ["secp256k1.mjs", "wallet.mjs"];
  ok("the signing modules are not in the bundle list",
     signers.every(m => !bundled.includes(m)), signers.join(", "));
}

/* ---------- 18. the calls that buy transistors ---------- */
H("18. Acquiring transistors");
{
  // Every one of these was decoded from a live revert or a live transaction.
  // Hardcoding a selector you worked out by hand is how a day gets lost, so
  // the audit re-derives all of them from their signatures.
  const derived = {
    mint: "mint(uint256,uint256)",
    mintPrice: "mintPrice()",
    minted: "minted()",
    supplyCap: "supplyCap()",
    transistors: "transistors()",
    balanceOf: "balanceOf(address,uint256)",
    createCPU: "createCPU(string,string,string,uint256,uint256)",
    approve: "approve(address,uint256)",
    allowance: "allowance(address,address)",
  };
  const wrong = Object.entries(derived).filter(([k, sig]) => TSEL[k] !== keccakHex(utf8(sig)).slice(0, 8));
  ok(`every transistor selector is the hash of its signature (${Object.keys(derived).length})`,
     wrong.length === 0, wrong.length ? wrong.map(([k]) => k).join(", ") : Object.keys(derived).join(" "));

  // The exact bytes X Layer answered `10.00 USDT` to. If the encoder drifts,
  // this catches it without spending anything.
  const cpu = createCPUData("ANNEAL", "ANL", "A self-rewiring agent policy.", 100000, 0);
  ok("createCPU encodes head, tail and three dynamic strings",
     cpu.length === 714 && cpu.slice(0, 10) === "0x47f9b5fd" &&
     cpu.slice(10, 74) === u256(0xa0) && cpu.slice(10 + 64 * 3, 10 + 64 * 4) === u256(100000),
     `${(cpu.length - 10) / 2} bytes of calldata`);

  ok("mint and approve encode their two words each",
     mintData(0, 30) === "0x" + TSEL.mint + u256(0) + u256(30) &&
     approveData(PAYMENT, 1000000) === "0x" + TSEL.approve + u256(BigInt(PAYMENT)) + u256(1000000));

  ok("allowance is asked owner-first, spender-second",
     allowanceData("0x" + "11".repeat(20), "0x" + "22".repeat(20)) ===
     "0x" + TSEL.allowance + u256(BigInt("0x" + "11".repeat(20))) + u256(BigInt("0x" + "22".repeat(20))));

  // The real revert X Layer returned for mint(0, 10) on a free processor.
  const real = "0xfb8f41b2000000000000000000000000a9bb3d889f03f11edba5a0bf26b91e9660032ae1" +
               u256(0) + u256(1000000);
  ok("the needed amount is read out of a real ERC20InsufficientAllowance revert",
     neededFromRevert(real) === 1000000n, amount(neededFromRevert(real)));

  // And out of the balance error, which is what the same call returns once the
  // approval has landed. Both were captured from X Layer, before and after the
  // approve that proved which token is actually charged.
  const afterApprove = "0xe450d38c" + u256(BigInt("0x7898596d10d14a85f4915f04850c869165d3a288")) +
                       u256(0) + u256(1000000);
  ok("and out of the ERC20InsufficientBalance revert the approval turns it into",
     neededFromRevert(afterApprove) === 1000000n &&
     shortfallKind(afterApprove) === "balance" && shortfallKind(real) === "allowance",
     "same price, different reason");

  // Anything that is not that error must come back null, so a caller can never
  // mistake an unrelated failure for a price.
  const notIt = ["0x", "0x08c379a0", "0xfb8f41b2", undefined, null, "0x" + "00".repeat(100)];
  ok(`unrelated reverts yield no price (${notIt.length} forms)`,
     notIt.every(d => neededFromRevert(d) === null));

  // Six decimals, printed with integer maths. A float would round 1.000001
  // dollars to something that is not what the contract asked for.
  // Eight decimals, printed with integer maths. The mint fee is 0.01 of a
  // token; a float would be rounding the actual price before showing it.
  const money = [[1000000n, "0.01 BEM"], [10000000n, "0.10 BEM"], [100000000n, "1.00 BEM"],
                 [1n, "0.00000001 BEM"], [0n, "0.00 BEM"]];
  ok(`BEM amounts print exactly (${money.length} cases)`,
     money.every(([n, want]) => amount(n) === want), money.map(([, w]) => w).join("  "));
}

console.log(`\n${"=".repeat(56)}\n  ${pass} passed, ${fail} failed\n${"=".repeat(56)}`);
process.exit(fail ? 1 : 0);
