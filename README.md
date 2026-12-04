# ANNEAL

An agent whose decision policy is a TapeOut circuit on X Layer, which watches how
its own decisions turn out and publishes a provably better successor when the
evidence justifies the cost.

**Live: https://anneal.brainycyber.com**

No dependencies anywhere. `node_modules` is empty and stays that way.

## Run it

```bash
node scripts/audit.mjs          # 129 checks, including the ABI encoders and the signer
node scripts/validate.mjs       # 25 checks against X Layer mainnet
node scripts/publish-lineage.mjs # tape out the designed generations (dry by default)
node scripts/synth-demo.mjs     # synthesis benchmark, every circuit proven
node scripts/chain-demo.mjs     # the agent on 36,320 real transactions
node scripts/leakage-check.mjs  # flips receipts and shuffles labels to try to catch a leak
node scripts/build-ui.mjs       # bundle engine + data into ui/index.html
node ui/serve.mjs               # preview at http://localhost:8731
node scripts/transistors.mjs --status --processor 0x…   # what the wallet can afford
```

## What is here

| Path | |
|---|---|
| `src/` | The engine. Portable: the same files run in Node and in the browser. |
| `scripts/` | Thin shells. Node only. |
| `ui/` | The console. `app.html` is the template, `index.html` is built. |
| `fixtures/` | 36,320 real X Layer transactions, so every result reproduces offline. |

The **engine** — the eleven modules the page bundles, listed in
`scripts/build-ui.mjs` — has no imports from `node:` and runs unchanged in both
Node and the browser. The audit enforces that, and also checks that the bundle
and the modules produce identical circuits.

The rest of `src/` is deliberately not portable and is deliberately not bundled:
`secp256k1.mjs` uses `node:crypto` for HMAC, and `wallet.mjs`, `chain.mjs` and
`feed.mjs` exist to sign and to talk to a node. **Nothing that can sign ever
reaches the browser**, and the audit checks that too.

## Results

36,320 real X Layer transactions, blocks 77413633..77415132. The objective is
net benefit per 1,000 transactions, where blocking a good transaction counts
five times worse than letting a revert through.

| | |
|---|---|
| **Failed transactions it stopped, as it ran** | **1,140 of 1,912 (59.6%)**, blocking 0.37% of good traffic |
| Trained on the first half, scored on the half it never saw | 75.9% caught, 0.58% blocked |
| Final circuit replayed over all 36,320, its own training data included | 86.8% — a ceiling, not a result |
| Generations designed, proven and taped out in that run | 3, costing 0.0026 OKB |
| Circuits on chain | the agent is still publishing — count them on [the processor](https://www.okx.com/web3/explorer/xlayer/address/0x40da653a117849622de158a74a3d9dfd27c66e4a) |

The first row is the honest one: every transaction is judged by the circuit that
was actually live when it arrived, so nothing is scored on data it was fitted
to. This project quoted the 86.8% until an independent review pointed out it was
measured in-sample. It is kept in the table, labelled, rather than deleted.

**And the result that argues against us.** A rule a person can write in ten
seconds, over the same features — `selector-flaky AND target-flaky AND NOT
calldata-big AND value-zero` — scores **20.81** net benefit per 1,000 on the
held-out half against the learned circuit's **14.81**. On this window the
machinery does not beat a human baseline. What it does instead is find that rule
with nobody in the loop, prove it over all 4,096 inputs, and put it somewhere
anyone can check it. `node scripts/chain-demo.mjs` prints both, side by side.

Read [CHAIN-DATA.md](CHAIN-DATA.md) for the rest of what is wrong with these
figures: the window is not typical, and 69.3% of the failures in it are one
contract.

## Documents

- [FORMAT.md](FORMAT.md) the tapnet netlist format, which is documented nowhere else
- [SYNTHESIS.md](SYNTHESIS.md) how a truth table becomes a cheap proven circuit
- [LEARNING.md](LEARNING.md) the loop, the failures that shaped it, and the night it thrashed
- [CHAIN-DATA.md](CHAIN-DATA.md) the real data, and its limits
- [TRANSISTORS.md](TRANSISTORS.md) what tape-out actually costs, which is not what the fee says

## Publishing

Neither publisher ever holds a key. They build calldata; a wallet signs it.

```bash
node scripts/deweb-publish.mjs --container 0x...   # the page, on chain
node scripts/announce.mjs --processor 0x... --id 1 --to 0x...   # the changelog
```

The console is 7 chunks, 8 transactions, about **0.000705 OKB** (run `node scripts/deweb-publish.mjs` for today's figure; it grows with the page). Names on X Layer
currently cost nothing: `DomainBinding.monthlyFee()` returns zero.

## Deploying

Pushing to `main` deploys to Cloudflare Pages: build `node scripts/build-ui.mjs`,
output `dist`. Nothing else is configured, because the page has no backend.

A container is also available if you would rather host it yourself.

```bash
docker build -t anneal .
docker run -p 8080:8080 anneal
```

`server.mjs` serves `ui/` and nothing else, on `PORT` (default 8080), with
`/healthz` for the platform's health check. There is no backend: the page reads
X Layer directly from the browser, so nothing needs a key, a database or an
outbound allowlist.

Rebuild the page after changing `ui/app.html` or the engine:

```bash
node scripts/build-ui.mjs
```

This is a convenience. The page is meant to live on DeWEB, where there is no
server at all, and `scripts/deweb-publish.mjs` prepares that.

## Known limits

- The TapeSend hub on X Layer answers with implementation `0xf6b8...9261`, which
  is not the one TapeKit pins for this chain. It has been upgraded since. Verify
  before relying on message delivery.
- `tapeout()` burns one ERC-1155 transistor per NAND gate before it charges
  anything, and reverts with a bare `ERC1155InsufficientBalance` if you have
  none. Transistors are bought with BEM, not OKB. See
  [TRANSISTORS.md](TRANSISTORS.md).
- `IR` is combinational by design: `emit()` only produces NAND. Sequential
  circuits are built with tapnet's `Builder`.
- Exhaustive proof caps at 22 inputs. Past that this needs a SAT check and the
  word "proven" needs qualifying.
- The cost formula's `g` may or may not include latches. We read it as excluding
  them, which changes nothing while policies stay combinational.
