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
import { extract, netBenefit, N_FEATURES } from "../src/xlayer-features.mjs";
import { encodeBytesArg, decodeBytesReturn, u256 } from "../src/chain.mjs";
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

console.log(`\n${"=".repeat(56)}\n  ${pass} passed, ${fail} failed\n${"=".repeat(56)}`);
process.exit(fail ? 1 : 0);
