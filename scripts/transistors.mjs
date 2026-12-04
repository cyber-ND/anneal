// Acquire the transistors tape-out burns, and report on them.
//
//   node scripts/transistors.mjs --status
//   node scripts/transistors.mjs --mint --processor 0x… --amount 9985 [--live]
//
// Payment is in BEM (8 decimals), never OKB and never a stablecoin.
//   node scripts/transistors.mjs --create-cpu --name ANNEAL --symbol ANL [--live]
//
// Same three guards as the agent: --live is required to broadcast, every call
// is simulated first, and a cap in BEM is checked before any approval. The
// cap matters more here than in the runner, because an approval is a standing
// permission for someone else's contract to take money later.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { XLAYER, SEL, call, rpc, u256, tapeoutFee } from "../src/chain.mjs";
import { toPrivateKey, addressOf, checksum, sendTransaction } from "../src/wallet.mjs";
import {
  PAYMENT, TSEL, mintData, approveData, allowanceData, erc20BalanceData,
  balanceData, createCPUData, neededFromRevert, amount,
} from "../src/transistors.mjs";
import { flag as hasFlag, opt as argOpt, num as argNum } from "../src/guards.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const flag = n => hasFlag(argv, n);
const opt = (n, d) => argOpt(argv, n, d);

const LIVE = flag("--live");
let MAX_PAY, PROCESSOR;
try {
  MAX_PAY = argNum(argv, "--max-pay", 0.5);   // BEM, for this one invocation
  PROCESSOR = (opt("--processor", process.env.ANNEAL_PROCESSOR) || "").toLowerCase();
} catch (e) {
  // A cap that cannot be parsed must stop the run, not fall back to a default.
  console.error(e.message);
  process.exit(1);
}

const KEY = process.env.ANNEAL_PRIVATE_KEY;
const priv = KEY ? toPrivateKey(KEY) : null;
const ME = (priv ? addressOf(priv) : (process.env.ANNEAL_ADDRESS || "")).toLowerCase();
if (!ME) {
  console.error("Set ANNEAL_PRIVATE_KEY (to act) or ANNEAL_ADDRESS (to look).");
  process.exit(1);
}

const big = async (to, data) => BigInt(await call(to, data.replace(/^0x/, "")));

/** Simulate; return null on success, or the needed allowance, or throw. */
async function probe(to, data, value = 0n) {
  try {
    await rpc("eth_call", [{ from: ME, to, data, value: "0x" + value.toString(16) }, "latest"]);
    return { ok: true, needed: 0n };
  } catch (e) {
    const needed = neededFromRevert(e.data);
    if (needed !== null) return { ok: false, needed };
    const d = String(e.data || "").replace(/^0x/, "");
    if (d.slice(0, 8) === "08c379a0") {
      const len = Number(BigInt("0x" + d.slice(72, 136)));
      throw new Error(Buffer.from(d.slice(136, 136 + len * 2), "hex").toString());
    }
    throw new Error(d ? "custom error 0x" + d.slice(0, 8) : (e.message || String(e)));
  }
}

async function tokenOf(processor) {
  try { return "0x" + (await call(processor, TSEL.transistors)).slice(26); }
  catch { // older processors keep it in slot 0 and expose no getter
    const s = await rpc("eth_getStorageAt", [processor, "0x0", "latest"]);
    return BigInt(s) ? "0x" + s.slice(26) : null;
  }
}

async function status() {
  const okb = BigInt(await rpc("eth_getBalance", [ME, "latest"]));
  const bem = await big(PAYMENT, erc20BalanceData(ME));
  console.log(`wallet   ${checksum(ME)}`);
  console.log(`OKB      ${(Number(okb) / 1e18).toFixed(6)}`);
  console.log(`BEM      ${amount(bem)}`);
  if (!PROCESSOR) return console.log("\nNo --processor given, so no transistor balance to report.");

  const token = await tokenOf(PROCESSOR);
  const [held, minted, cap, fee] = await Promise.all([
    big(token, balanceData(ME, 0)),
    big(token, TSEL.minted).catch(() => 0n),
    big(token, TSEL.supplyCap).catch(() => 0n),
    tapeoutFee(PROCESSOR),
  ]);
  console.log(`\nprocessor ${checksum(PROCESSOR)}`);
  console.log(`token     ${checksum(token)}`);
  console.log(`held      ${held} transistors  (one is burnt per NAND gate)`);
  console.log(`supply    ${minted} minted of ${cap}, ${cap - minted} left`);
  console.log(`tape-out  ${(Number(fee) / 1e18).toFixed(4)} OKB per circuit`);
  if (cap > minted) {
    const { needed } = await probe(token, mintData(0, 1n));
    console.log(`to mint   ${amount(needed)} flat, whatever the amount`);
  }
}

/** Approve exactly what is needed, never more. */
async function ensureAllowance(spender, needed) {
  const have = await big(PAYMENT, allowanceData(ME, spender));
  if (have >= needed) return console.log(`allowance already ${amount(have)}`);
  // Cap first. A price above the cap is a decision to refuse, and it is one
  // worth reporting whether or not the wallet happens to be empty today.
  if (!(Number(needed) / 1e8 <= MAX_PAY)) {
    throw new Error(`${amount(needed)} is over the --max-pay cap of ${MAX_PAY} BEM`);
  }
  const balance = await big(PAYMENT, erc20BalanceData(ME));
  if (balance < needed) {
    throw new Error(`need ${amount(needed)} and the wallet holds ${amount(balance)}. ` +
      `Get BEM (${PAYMENT}) on X Layer into ${checksum(ME)}.`);
  }
  // Approving an exact amount rather than the usual unlimited allowance: this
  // is a contract we did not write and the agent runs unattended.
  console.log(`approve  ${amount(needed)} for ${checksum(spender)}`);
  if (!LIVE) return console.log("         (dry run; pass --live to send)");
  const r = await sendTransaction({ to: PAYMENT, data: approveData(spender, needed) }, priv, { log: console.log });
  console.log(`         ${r.hash}`);
}

const mint = () => {
  if (!PROCESSOR) throw new Error("--mint needs --processor 0x…");
  return mintFrom(PROCESSOR);
};

async function mintFrom(processor) {
  const token = await tokenOf(processor);
  const [minted, cap] = await Promise.all([big(token, TSEL.minted), big(token, TSEL.supplyCap)]);
  const left = cap - minted;
  if (left <= 0n) throw new Error(`that processor is sold out (${minted} of ${cap})`);
  const want = BigInt(opt("--amount", String(left)));
  const qty = want > left ? left : want;

  const { needed } = await probe(token, mintData(0, qty));
  console.log(`mint     ${qty} transistors from ${checksum(token)} for ${amount(needed)}`);
  await ensureAllowance(token, needed);
  if (!LIVE) {
    console.log("         (dry run; pass --live to send)");
    return;
  }
  const r = await sendTransaction({ to: token, data: mintData(0, qty) }, priv, { log: console.log });
  console.log(`         ${r.hash}`);
  console.log(`held     ${await big(token, balanceData(ME, 0))}`);
}

const STORY = "A decision policy that rewrites itself. Each circuit here is a " +
  "generation ANNEAL proved cheaper than the one before it, on evidence it " +
  "gathered from X Layer without being asked.";

async function createCPU() {
  const F = XLAYER.factory;
  const name = opt("--name", "ANNEAL");
  const symbol = opt("--symbol", "ANL");
  const story = opt("--story", STORY);
  const supply = BigInt(opt("--supply", "100000"));
  // Zero on purpose. mint() charges the caller mintPrice x amount on top of the
  // protocol's flat fee, and the first caller here is us. A price set now to
  // earn from other people would be a price we pay to stock our own processor,
  // so the supply gets minted first and the question of charging comes later.
  const price = BigInt(opt("--mint-price", "0"));
  const data = createCPUData(name, symbol, story, supply, price);

  const { needed } = await probe(F, data);
  console.log(`create   processor "${name}" (${symbol}), ${supply} transistors, for ${amount(needed)}`);
  await ensureAllowance(F, needed);
  if (!LIVE) return console.log("         (dry run; pass --live to send)");

  const before = Number(BigInt(await call(F, SEL.cpuCount)));
  const r = await sendTransaction({ to: F, data }, priv, { log: console.log });
  console.log(`         ${r.hash}`);
  const after = Number(BigInt(await call(F, SEL.cpuCount)));
  if (after <= before) throw new Error("the factory's cpuCount did not move; the processor was not created");
  const cpu = "0x" + (await call(F, SEL.cpuAt + u256(after - 1))).slice(26);
  console.log(`         processor ${checksum(cpu)}`);

  // Creating a processor does NOT hand you its transistors — checked against
  // five live processors, every one of whose creators holds zero. Without this
  // second step we would own a processor we could not tape out on, and anyone
  // could mint our whole supply out from under us for the flat fee.
  if (!flag("--no-mint")) {
    console.log(`\nstocking it, because creators are not given the supply:`);
    await mintFrom(cpu);
  }
  writeProcessor(cpu);
}

/** Record the processor in .env, so the agent publishes to it by default. */
function writeProcessor(cpu) {
  const env = join(root, ".env");
  if (!existsSync(env)) return;
  const text = readFileSync(env, "utf8");
  const line = /^ANNEAL_PROCESSOR=.*$/m;
  if (!line.test(text)) return;
  writeFileSync(env, text.replace(line, `ANNEAL_PROCESSOR=${cpu.toLowerCase()}`));
  console.log(`\n.env now points ANNEAL_PROCESSOR at ${checksum(cpu)}`);
}

const run = flag("--mint") ? mint : flag("--create-cpu") ? createCPU : status;
if ((flag("--mint") || flag("--create-cpu")) && LIVE && !priv) {
  console.error("--live needs ANNEAL_PRIVATE_KEY in the environment.");
  process.exit(1);
}
run().catch(e => { console.error("\n" + e.message); process.exit(1); });
