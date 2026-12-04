// Make a key for the agent, without the key passing through anything.
//
// Exporting a key out of a wallet app means it crosses a screen, a clipboard,
// and whatever is watching either. A key that was never in a wallet app
// crosses none of them. This generates one with the OS entropy source, writes
// it straight into .env, and prints only the address — the key itself is never
// written to stdout, so it does not reach a terminal log, a scrollback buffer
// or anything reading this process's output.
//
//   node scripts/new-wallet.mjs            # refuses if .env already has a key
//   node scripts/new-wallet.mjs --force    # replaces it
//
// The address it prints is the one to fund. This wallet is for the agent and
// nothing else: it should never hold more than a run costs.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addressOf, checksum, toPrivateKey } from "../src/wallet.mjs";
import { N } from "../src/secp256k1.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENV = join(root, ".env");
const force = process.argv.includes("--force");

if (!existsSync(ENV)) {
  console.error(".env is missing. Copy .env.example to .env first.");
  process.exit(1);
}
const before = readFileSync(ENV, "utf8");
const line = /^ANNEAL_PRIVATE_KEY=(.*)$/m;
const current = before.match(line);
if (!current) {
  console.error(".env has no ANNEAL_PRIVATE_KEY= line to write to.");
  process.exit(1);
}
if (current[1].trim() && !force) {
  console.error("A key is already set in .env. Re-run with --force to replace it,");
  console.error("but move the funds off the old address first: replacing the key");
  console.error("does not move anything, and the old address is only recoverable");
  console.error("from a copy of the key you are about to overwrite.");
  process.exit(1);
}

// Rejection sampling. A key must be in [1, n-1]; taking a random 256-bit number
// modulo n would bias the low end, and while the bias is far too small to be
// exploitable it costs nothing to not have it.
let key, priv;
for (;;) {
  key = randomBytes(32).toString("hex");
  const k = BigInt("0x" + key);
  if (k > 0n && k < N) { priv = toPrivateKey(key); break; }
}

writeFileSync(ENV, before.replace(line, `ANNEAL_PRIVATE_KEY=${key}`));
chmodSync(ENV, 0o600);   // owner only; the default umask is more generous
key = null;

const addr = checksum(addressOf(priv));
console.log(`new agent wallet: ${addr}`);
console.log(`the key is in .env and was never printed. .env is gitignored, dockerignored, and now chmod 600.`);
console.log(`\nFund this address on X Layer, then:`);
console.log(`  node scripts/transistors.mjs --status`);
