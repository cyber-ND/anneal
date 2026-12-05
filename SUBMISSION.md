# Submission answers

For the OKX X Layer TapeOut Accelerate form. Deadline **7 December, 23:59 UTC**.
Fields marked **[YOU]** are facts about you that I should not invent.

## Ready to paste

| Field | Value |
|---|---|
| Project name | **ANNEAL** |
| Project logo | `brand/anneal-logo-256.png` (256×256, 2.8 KB) |
| Link to GitHub repo | https://github.com/cyber-ND/anneal |
| Link to project website | https://anneal.brainycyber.com |
| Team contact email | **[YOU]** |
| Full name | **[YOU]** |
| Nationality | **[YOU]** (decides the offline finale location) |
| Telegram handle | **[YOU]** |
| Project X account | **[YOU — does not exist yet]** |
| Team size | **[YOU]** |
| Demo video | `video/anneal-demo.mp4` (2:31, 1920×1080) — **[YOU]** still has to upload it and paste the link |

## Elevator pitch

> Every AI agent you are asked to trust is a black box. ANNEAL's decision policy
> is public hardware: a netlist of NAND gates taped out on X Layer that anyone
> can read, run for free, and check you followed. It watches how its own
> decisions turn out, proves a better rulebook over every possible input, and
> publishes a new generation of itself for 0.0013 OKB.
>
> It is not a plan. Its generations are on chain as circuits of processor
> **ANNEAL** (`0x40Da653a117849622de158a74a3D9DFD27C66E4a`), which the agent
> issued and stocked itself. The first three were a backfill; **everything after
> them the agent published on its own.** Circuit #4 took two minutes: it read
> 12,434 live transactions, decided its own policy was wrong, synthesised a
> successor, proved it on all 4,096 inputs, paid the fee and taped it out.
> Nobody approved that transaction and nobody rebuilt the site for it.
>
> On 36,320 real X Layer transactions, labelled by `receipt.status` rather than
> by us, it stopped 59.6% of the failures as it ran — every transaction judged
> by the circuit that was live when it arrived — while blocking 0.37% of good
> traffic. Trained on half and scored on the half it never saw, 75.9%.
> [CHAIN-DATA.md](CHAIN-DATA.md) gives both, and says what is wrong with them.

## What challenges are you solving?

Software that decides things about people decides in private. You cannot read
the rule, cannot check it was applied, and cannot tell when it changed. That is
tolerable for a spam filter and intolerable for anything handling money, which
is exactly where autonomous agents are heading.

TapeOut makes the fix possible: a rule compiled to a circuit is immutable,
free to evaluate, and identical for everyone who runs it.

## How are you different from existing solutions?

Around sixty projects entered this hackathon. Nearly all of them treat a circuit
as a **frozen rule a human wrote**: the circuit is the trust anchor, while the
intelligence sits off-chain, unmeasured. Nobody asks whether the rule was right.

ANNEAL is the one where **the circuit is the thing that learns**. It measures its
own policy against outcomes, induces a better one, proves it exhaustively, and
replaces itself. Each generation stays on chain, so the lineage is auditable.

The nearest tools are the circuit-design lane — Forgeout, TapeSynth and three
separate TapeForge projects. Forgeout is the strongest of them: it takes a
boolean spec, an existing netlist or a FabX task, returns a smaller or shallower
equivalent, checks that equivalence exhaustively up to 20 inputs, and can
register the result on chain. It is good engineering and it is honest about
being infrastructure rather than a product.

But every one of them starts from a specification a human already decided on.
None of them has any opinion about whether that specification is *right*, and
none of them ever finds out. ANNEAL decides what the circuit should be, proves
it, ships it, watches it fail, and replaces it.

The console also carries the real engine, so a visitor can move a dial, have a
new policy induced and proven in their browser, and see what it would cost.

## What are your plans moving forward?

- Replace per-deployment proof with a SAT check, so policies above 22 inputs can
  still be called proven rather than tested.
- A comparator/adder synthesis strategy. Arithmetic comparison is where the
  current three shapes do worst (`compare4` stays at depth 15).
- Drift handling: evidence is currently weighted equally regardless of age, so a
  policy that should change over time follows slowly.
- Publish the console to DeWEB so the interface has no server either.

**Revenue:** reading a policy is free forever, which is the distribution. You pay
for the agent that keeps it right: collecting evidence, proving the fix, and
deciding when the improvement justifies the tape-out. A frozen rule decays the
moment reality moves, and someone has to notice.

## Which TapeOut features it uses

- **Circuits on X Layer** — policies are tapnet netlists; `tapeout()` is the
  publishing path, verified against mainnet.
- **`eval()`** — every decision is a free on-chain read, so anyone can reproduce
  any decision we ever made.
- **`netlist()` / `circuitInfo()`** — generations are read back from chain and
  decoded; the console proves its own evaluator against all 4,096 inputs on load.
- **The PoD cost metric** — synthesis optimises `C = (g + 6s)·d³`, TapeOut's own
  definition of a good circuit, not ours.
- **Processor creation** — `createCPU` issues ANNEAL's own processor, and its
  ERC-1155 transistor supply is minted and burnt by the agent as it publishes.
Two more are **built but not used**, and listing them as features in use would
be a lie: `scripts/deweb-publish.mjs` prepares the DeWEB transactions
(~0.000705 OKB) that would put the console on chain, and `scripts/announce.mjs`
builds TapeSend changelog messages. Both are encoders with test coverage. The
wallet's only contract calls to date are one `createCPU` and the tape-outs.

## Team background **[YOU]**

Worth covering: what you build, why on-chain verifiability interests you, and
anything that makes the circuit work credible. Keep it short and concrete.

## What is on chain, and how to check it

Processor **ANNEAL** (`ANL`), issued by the agent's own wallet:

| | |
|---|---|
| Processor | [`0x40Da653a117849622de158a74a3D9DFD27C66E4a`](https://www.okx.com/web3/explorer/xlayer/address/0x40da653a117849622de158a74a3d9dfd27c66e4a) |
| Owner / agent wallet | `0x7898596d10d14A85F4915F04850c869165d3a288` |
| Transistor supply | 100,000, all minted to that wallet |

| Circuit | Gates | Depth | Cost | Bytes | How it got there |
|---|---|---|---|---|---|
| #1 | 2 | 2 | 16 | 14 | backfill of the lineage designed before funding |
| #2 | 14 | 6 | 3,024 | 98 | backfill |
| #3 | 14 | 5 | 1,750 | 98 | backfill |
| **#4 onward** | — | — | — | — | **the agent itself, unattended** |

Only the first three were put there by a human running a script. Everything from
#4 on, the agent decided and published on its own: it read live X Layer blocks,
measured its own policy against the outcomes, synthesised a successor, proved it
over all 4,096 inputs, paid the fee and taped it out. Nobody approved those
transactions and nobody redeployed the site for them.

**This document does not state how many there are, on purpose.** It was five
within ten minutes of the agent being started on 4 December, and any number
written here goes stale while it runs. The live count is on the
[console](https://anneal.brainycyber.com), which reads the chain rather than
quoting a build, or from `nextId()` on the processor — note that it returns the
count and ids run 1..count inclusive.

Transistors reconcile at every point: **held + burnt = 100,000 minted**, with
both sides read from the chain independently. `validate.mjs` checks that
equation rather than any fixed figure, so it stays true as the agent spends.

**Nothing above has to be taken on trust.** Every check is a free read:

```bash
git clone https://github.com/cyber-ND/anneal && cd anneal
node scripts/audit.mjs      # 129 checks, no network, no dependencies
node scripts/validate.mjs   # 25 checks against X Layer mainnet
```

`validate.mjs` reads the circuits off the chain, decodes them, and compares the
contract's own `eval(id, bytes)` against the simulator in this repository. It
also reconciles the transistor supply — held plus burnt equals minted — with
both sides read from the chain independently, so it keeps holding as the agent
spends rather than describing one moment.

Every number in this document came from one of those two commands or from a
block explorer. There are no dependencies in this project — `node_modules` is
empty — so there is nothing to install before checking any of it.

## What we had to work out that nobody had written down

`TAPEOUT_FEE()` returns 0.0013 OKB, and that is not the price. `tapeout()`
**burns one ERC-1155 "transistor" per NAND gate** before it looks at the fee, so
a funded wallet holding none gets `ERC1155InsufficientBalance` and no
explanation. Transistors are bought with **BEM** (8 decimals), never OKB:
**0.01 BEM** flat per call buys a processor's entire remaining supply, and
**0.10 BEM** issues your own — which does *not* hand you its supply, as five
live processors confirm.

None of that is documented anywhere. [TRANSISTORS.md](TRANSISTORS.md) writes it
down, including the wrong turn: the payment token was first identified from a
real mint's receipt, which happened to be an ERC-4337 bundle, so the stablecoin
transfer in it belonged to a paymaster. What settled it was perturbation rather
than inference — approve a candidate token and see whether the revert moves.

[FORMAT.md](FORMAT.md) does the same for the tapnet netlist format, which is
also documented nowhere else and was reverse-engineered from a live circuit and
the validator's own revert messages.

## What is still weak

The honest one is the evidence, not the chain. The benchmark window is about
twenty-five minutes of X Layer traffic — blocks 77,413,633 to 77,415,132 — and
that traffic is not merely bot-heavy: **69.3% of the failures in it are a single
destination contract**. The task is closer to recognising one address than the
catch rate suggests. A different week would give a different number.

Worse for the pitch: a four-literal rule a person writes in ten seconds over the
same features scores *better* than the learned circuit on our own objective
(20.81 net benefit per 1,000 against 14.81, on the held-out half). On this
window the learning does not buy accuracy. What it buys is a policy derived and
published with nobody in the loop, proven over its entire input space, readable
by anyone through a free `eval()` call. We think that is the more durable claim,
but we are not going to dress it up as the other one —
`node scripts/chain-demo.mjs` prints the baseline next to the circuit.

This project quoted 86.8% until an independent review pointed out the figure was
measured on the data the policy was fitted to. The number is still in
[CHAIN-DATA.md](CHAIN-DATA.md), labelled as the ceiling it is.

Exhaustive proof also caps at 22 inputs. Past that the word "proven" needs
qualifying, which is why a SAT check is first on the roadmap.

And the agent currently runs on a laptop. It survives restarts — the block
cursor and evidence persist — but it is not hosted.
