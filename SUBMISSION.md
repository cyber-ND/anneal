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
| Demo video | not started |

## Elevator pitch

> Every AI agent you are asked to trust is a black box. ANNEAL's decision policy
> is public hardware: a few hundred NAND gates taped out on X Layer that anyone
> can read, run for free, and check you followed. It watches how its own
> decisions turn out, proves a better rulebook over every possible input, and
> publishes a new generation of itself for 0.0013 OKB.
>
> On 36,320 real X Layer transactions, labelled by `receipt.status` rather than
> by us, it stops 86.8% of failing transactions while blocking 0.60% of good
> traffic, across three generations. Publishing all three costs 0.0039 OKB, which has not been spent yet: the console reads the chain and says so itself.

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

The two nearest tools, TapeSynth and Forgeout, are one-shot optimisers that take
Verilog or PLA input. They optimise a circuit you already decided on. ANNEAL
decides what the circuit should be, proves it, ships it, watches it fail, and
replaces it.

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
- **DeWEB / TapeKit** — `scripts/deweb-publish.mjs` prepares the five
  transactions (~0.000705 OKB) that put the console on chain.
- **TapeSend** — `scripts/announce.mjs` builds the on-chain changelog messages.

## Team background **[YOU]**

Worth covering: what you build, why on-chain verifiability interests you, and
anything that makes the circuit work credible. Keep it short and concrete.

## The one real gap

**No circuit of ours exists on X Layer yet.** Every tape-out so far has been a
dry run: free, and they prove the netlists are accepted, but nothing is minted.

The pitch says the agent publishes generations of itself, and it now does.
Three generations are on chain as circuits #1, #2 and #3 of processor
**ANNEAL** (`0x40Da653a117849622de158a74a3D9DFD27C66E4a`), which the agent issued and
stocked itself. The console reads them live; it is not quoting a file.

The netlists on chain are byte-identical to the ones designed offline, and the
contract's own `eval(id, bytes)` agrees with our simulator on every input
sampled. Anyone can check both without spending anything.

Fixing it needs an X Layer wallet with two kinds of funds, and finding the
second one took a day. Three generations cost **0.0039 OKB** in fees, well under
a cent — but `tapeout()` burns one ERC-1155 transistor per NAND gate before it
charges that fee, and transistors are bought with BEM, not OKB: **0.01 BEM**
buys an entire processor's remaining supply, or **0.10 BEM** issues your own.
Thirty transistors cover all three generations. [TRANSISTORS.md](TRANSISTORS.md)
documents the whole mechanism, which is written down nowhere else.

Then the submission can cite a processor address and circuit IDs, and the console
can read its own lineage off the chain instead of a JSON file.
