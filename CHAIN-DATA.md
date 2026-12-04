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
then the counters are updated. `scripts/leakage-check.mjs` tries to catch that
going wrong.

It used to do so badly. The old test asserted that features over the first K
transactions were byte-identical to features over the whole file truncated to K
— which sounds decisive and is in fact vacuous, because the extractor is a
single forward loop and that identity holds for *any* feature, including one
defined as `r.ok === 0`, which is the label itself. An independent reviewer
demonstrated exactly that: they swapped in the label as a feature, the old
checker passed it, and the build then reported catching 100% of reverts with
zero false positives.

What runs now can fail:

- **Flip one receipt.** A transaction's own outcome must not move its own
  features, nor any earlier transaction's. Later ones must move, or the history
  counters are inert. This is the test that catches a feature reading its own
  label.
- **Tamper with every post-execution field**, not a hardcoded check for
  `gasUsed`: anything outside the set a sender knows before broadcasting is
  replaced with nonsense, one field at a time, and the features must not budge.
- **Shuffle the outcomes.** With the relationship between features and labels
  destroyed, the agent must find nothing worth paying for. It earns 0.00 net
  benefit per 1,000 on shuffled labels and deploys no successor, against 14.04
  on the real stream. On the cheating build above, shuffled scored 48.90 against
  real 50.72 — nearly identical, which is the signature of a leak.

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

**What it actually did, over 36,320 transactions**, every one judged by the
circuit that was live when it arrived:

```
reverts caught      1,140 of 1,912      59.6%
reverts missed        772
good txs blocked      126                0.37% of good traffic
tape-outs               2                0.0026 OKB total
netlist                                  98 bytes, accepted by X Layer
```

Two other numbers, because one of them is the one this project used to quote:

```
trained on the first 18,160, scored on the 18,160 it never saw
                     769 of 1,013       75.9%   0.58% blocked
final circuit replayed over all 36,320, training data included
                   1,660 of 1,912       86.8%   0.60% blocked
```

The 86.8% is a resubstitution estimate: it measures how well the final policy
fits the data that produced it. It appeared in this document, the README and the
elevator pitch as though it were a result. It is not one, and the gap between it
and 59.6% is the cost of having said so.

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

**The traffic is bot-heavy, and far more concentrated than "bot-heavy" suggests.**
36,320 transactions from only 678 senders hitting 310 destinations — but of the
1,912 failures, **1,325 (69.3%) are a single destination**,
`0x9c3caeb6f5309358b01a771af7dee9245ef3e5de`. The top three account for 79.6%,
the top five for 86.5%. The task is therefore much closer to "recognise one
contract" than the catch rate implies, and the history features are powerful
here precisely because of it. Against diverse retail traffic they would carry
far less signal.

**The gas case is modest.** Had the final policy run from the start it would
have prevented 0.011761 OKB of wasted gas while stopping 0.007812 OKB of good
traffic. Net positive, but small — X Layer gas is cheap. A pitch built on the
gas number would be a weak one.

**A hand-written rule does as well.** `selector-flaky AND target-flaky AND NOT
calldata-big AND value-zero`, four literals over the same features, scores 20.81
net benefit per 1,000 on the held-out half; the learned circuit scores 14.81. On
this window the search, the induction and the tape-out do not buy accuracy. They
buy a policy nobody wrote by hand, proven over its whole input space, published
where anyone can run it. That is a real thing to sell, but it is not the thing
the headline implied.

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
