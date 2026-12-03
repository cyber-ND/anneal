# Running on real X Layer traffic

Day 3 proved the loop on a simulated world. This replaces it with real
transactions and real outcomes. Nothing about the agent changed — only
`sample()` and `trueLabel()` were swapped for a chain harvester, exactly as
planned.

## The label

**`receipt.status`.** The transaction reverted, or it did not. Nobody assigns it,
nobody can argue with it, and anyone can re-derive it from the chain.

That makes the product concrete: a guard that refuses transactions about to
waste gas, whose policy is an on-chain circuit anyone can read and run for free.

## The data

```
36,320 transactions   blocks 77,413,633 .. 77,415,132   (~25 minutes of chain time)
 1,912 reverted       5.26%
   678 distinct senders     310 distinct destinations
```

L2 system deposits (type `0x7e`, one per block, always successful) are not user
traffic and are excluded.

## The features, and the discipline behind them

Twelve booleans. Seven come from the transaction itself — is the destination a
contract, is the value zero, is the calldata empty or large, is the gas limit
high or low, is the sender new. Five are historical: has this destination failed
before, is it failing often, has this sender failed before, is this function
selector failing often, is the destination new.

The historical ones are where a benchmark usually quietly cheats. They are
computed from the running counters **as they stood before each transaction**,
then the counters are updated. `scripts/leakage-check.mjs` proves it for the five history features rather than
asserting it: features computed over the first K transactions are byte-identical
to features computed over the whole file and truncated to K, at six different
values of K. If any feature looked ahead — a global revert rate, a destination's
eventual reputation — that test fails immediately. It also confirms no receipt
field reaches the features, and that the history features are not inert.

```
PASS  first 1 / 10 / 500 / 5,000 / 20,000 / 36,319 transactions identical in isolation
PASS  features ignore gasUsed (a receipt field)
PASS  history features do depend on past outcomes
```

## The objective

Accuracy is useless here: refusing to ever block scores 94.7% on its own. The
agent optimises **net benefit per 1,000 transactions**, where blocking a
legitimate transaction counts as **5× worse** than letting a revert through.
That multiplier is a stated product judgement, fixed before the run, not a knob
turned afterwards to make the numbers look good.

The agent starts with **no policy at all** — generation 1 allows everything, a
2-gate circuit — and has to learn when to refuse from outcomes alone.

## What happened

| Gen | Gates | Depth | C | Bytes | Net/1k | Spent | Why |
|---|---|---|---|---|---|---|---|
| 1 | 2 | 2 | 16 | 14 | — | — | allow everything |
| 2 | 14 | 6 | 3,024 | 98 | 8.58 | 0.0013 | net benefit +8.58, rule held 4 proposals |
| 3 | 14 | 5 | 1,750 | 98 | 18.00 | 0.0013 | same benefit, 42% cheaper circuit |

**Final policy over all 36,320 transactions:**

```
reverts caught      1,660 of 1,912      86.8%
reverts missed        252
good txs blocked      208                0.60% of good traffic
tape-outs                2               0.0026 OKB total
netlist                                  98 bytes, accepted by X Layer
```

The strongest rule it found, unprompted:

```
to-contract & selector-flaky & !calldata-big & target-flaky -> block
```
Precision climbed from 81% to 89% as evidence accumulated, and it held for four
proposals before the agent was willing to spend on it.

Generation 3 is the behaviour worth pointing at. Net benefit was unchanged, so
there was no accuracy case for it at all — the agent took it because the same
decisions could be made by a circuit **42% cheaper to run**. That is the second
branch of the spend rule firing on its own.

It also declined roughly ten proposals outright, most with "would lose net
benefit". At batch 12 the live policy had a genuinely bad stretch (net/1k went
to −10.67) and it still held rather than thrashing.

## What is wrong with this result

These caveats matter more than the headline.

**The window is not representative.** An earlier 200-block sample showed a
**1.07%** revert rate; this 1,500-block window shows **5.26%**. Five times
different. Whatever was happening here — a bot loop against a failing contract —
is not steady-state X Layer.

**The traffic is bot-heavy.** 36,320 transactions from only 678 senders hitting
310 destinations. The history features are powerful here precisely because the
same actors repeatedly hit the same failing contracts. Against diverse retail
traffic they would carry far less signal, and 86.8% should be read as an upper
bound, not a typical figure.

**The gas case is modest.** The final policy would have prevented 0.011761 OKB of
wasted gas while stopping 0.007812 OKB of good traffic. Net positive, but small —
X Layer gas is cheap. The value here is the 86.8% catch rate, not the gas saved,
and a pitch built on the gas number would be a weak one.

**Some learned rules are near-trivial.** Alongside the real ones the learner
emits broad allow-rules like `!calldata-big -> allow` (precision 85%), which are
mostly undoing its own over-blocking rather than expressing anything.

**One window, one chain, 25 minutes.** No claim about other periods is supported
by this run.

## Reproducing

```bash
node scripts/harvest.mjs 1500     # re-harvest (the window will differ)
node scripts/leakage-check.mjs    # prove the features are causal

### What that proof does not cover

The test works by replaying a prefix of the data and checking that every
observation comes out identical to the full pass. That catches any feature
built from a counter that ran ahead of the decision. It cannot catch
`to-contract`, because `feed.mjs` resolves `eth_getCode(to, "latest")` once at
harvest time and bakes the answer into every row, so the value is the same in
both passes by construction.

Measured, not hand-waved: of the 217 destinations labelled as contracts in this
window, 2 had no code at the first block of the window. That is 3 rows out of
36,320, or 0.008%. Real, and small enough not to move any figure here, but it
is a hole in the proof and not in the data. `to-contract` also fires on 99.6%
of rows, so it carries almost no information either way.
node scripts/chain-demo.mjs       # run the agent on the saved dataset
```

The dataset is committed, so `chain-demo` and `leakage-check` reproduce these
exact numbers without touching the network.
