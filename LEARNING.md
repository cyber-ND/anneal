# The learning loop

Day 3. Where ANNEAL stops being a compiler and becomes an agent: it watches how
its own decisions turn out, works out where its policy is wrong, builds a proven
successor, and decides whether the improvement is worth spending on.

```
decide -> observe -> induce rules -> synthesise & prove -> decide to spend -> tape out
```

## Induction: rules, not patterns

The first version of this was wrong, and the way it was wrong is worth keeping.

It overrode the live policy at each **input pattern** seen often enough. With 12
features there are 4,096 patterns and traffic is sparse, so most are never seen
twice. The agent corrected only what it had literally already met and never
learned the rule behind its mistakes. Across 2,240 observations it promoted
**nothing**, and true accuracy stayed at 89.7%.

So it learns **rules** instead — conjunctions of features, in the style of
CN2/RIPPER. One rule corrects up to 2^k patterns at once, including patterns
never observed. That is the whole difference between memorising and generalising.

Three failures shaped the learner, and each is a guard in the code now:

**It chased rules that fixed nothing.** Greedy precision walked straight into
`unverified & mixer` — a flawless block predictor the live policy *already
implemented*. Perfect rule, zero value. A literal now only counts if the rule
still covers `minHits` of the policy's actual mistakes.

**It over-specialised.** Growth produced `mixer & outflow & burst & !dormant`
where the real pattern is `outflow & burst & !dormant`. The extra literal only
narrows what the rule generalises to. Rules are now pruned afterwards: drop any
literal the rule does not need.

**It forgot.** One greedy run commits to whichever first literal looks best, and
that choice shifts as evidence arrives. The learner found `inf-approval &
low-liq`, then **lost it again** three batches later. It now grows from several
starting literals and keeps the best finished rule.

Precision is always measured over *every* observation matching a rule, not just
the mistakes. A rule that catches the blocks but also sweeps up legitimate
traffic scores badly — which is what stops the agent trading misses for false
blocks. Those two are counted separately throughout, because they are not
interchangeable to anyone real.

## Deciding whether to spend

Tape-out costs 0.0013 OKB and cannot be undone. The fee is trivial next to a
stream of decisions, so the gate exists to refuse spending on **noise**, not to
ration money. A successor must either decide meaningfully better, or decide
equally well for meaningfully less:

- accuracy up by at least 1.5 points, **or**
- no loss of accuracy and a circuit at least 25% cheaper

with one refinement. A rule that keeps being re-derived as evidence accumulates
is a real pattern rather than a fluke of one batch, so after it survives three
proposals its bar is halved. Persistence is itself evidence.

Scoring is **prequential**: each batch scores the live circuit *before* the
agent learns from it, so no generation is judged on data it was fitted to.

That is true of the per-batch table and of the headline catch rate in
[CHAIN-DATA.md](CHAIN-DATA.md) — but it was *not* true of the headline this
project published for its first week. That number came from replaying the final
circuit over every batch, training data included, which is a different and much
flattering thing. Prequential 59.6%, in-sample 86.8%. Both are printed now.

## What it does

Simulated traffic, 14 batches of 160. Circuits, proofs, costs and netlist bytes
are real throughout; only the feature draws and outcome labels are synthetic,
because a hidden ground truth is the only way to measure whether the agent
genuinely improved rather than became more confident about what it was shown.

| Gen | Gates | Depth | C | Bytes | True accuracy | Spent | Why |
|---|---|---|---|---|---|---|---|
| 1 | 4 | 3 | 108 | 28 | 89.7% | — | initial deployment |
| 2 | 10 | 5 | 1,250 | 70 | 97.1% | 0.0013 | accuracy +9.1 points |
| 3 | 18 | 7 | 6,174 | 126 | 99.4% | 0.0013 | accuracy +1.9 points |

**89.7% → 99.4%, for 0.0026 OKB.**

The rules it recovered are the real ones:

```
outflow>90% & burst-tx & !dormant   -> block     precision 100%
inf-approval & low-liq              -> block     precision 100%
mixer<=3hop & outflow>90% & night   -> block     precision  95%
```

Nobody gave it those. They were induced from scattered, 2%-noisy outcomes.

Just as important, watch batch 9. It finds a fourth genuine rule —
`peer-flag & age<7d & first-seen`, precision 100% — worth **+0.6 points**, and
**holds**. That clause fires on under 1% of traffic. The agent declines to spend,
and says why. A system that promoted every true rule it found would not be
exercising judgement.

## The night it thrashed

On 4 December 2026 the agent was started unattended against live X Layer traffic
and taped out five circuits in ninety minutes: #4 through #8, at gaps of 25.6,
7.0, 7.0 and 7.1 minutes. Seven minutes is the `--interval 300` poll timer plus
harvest time. The promotion gate was firing on essentially every cycle.

The cause was not the gate. It was that **the agent being run was not the agent
that had been benchmarked.** `scripts/chain-demo.mjs` ran with `minEvidence`
3,000, `minSupport` 25, `minHits` 10 and a promotion bar of 1.0. The live runner
set only the bar, at 0.5, and silently inherited the library defaults for the
rest: `minEvidence` **200**, `minSupport` 12, `minHits` 8. Half the bar and a
fifteenth of the evidence. Every published measurement described a configuration
that was never the one spending money.

What it produced, scored on the benchmark window:

| gen | gates | depth | C | caught | net/1k | |
|---|---|---|---|---|---|---|
| 3 | 14 | 5 | 1,750 | 86.8% | 17.07 | designed, by hand |
| 4 | 21 | 7 | 7,203 | 86.2% | 13.30 | unattended |
| 5 | 13 | 5 | 1,625 | 76.2% | 15.58 | unattended |
| 6 | 28 | 8 | 14,336 | 78.6% | 14.37 | unattended |
| 7 | 24 | 7 | 8,232 | 78.3% | 16.74 | unattended |

Every unattended generation is worse than generation 3 on that window, and
generation 6 costs eight times as much to run. In fairness they learned on live
traffic rather than this window, so it is off-distribution for them — but the
cost regression is measurable against any distribution, and the agent never
validated a successor on data it had not fitted.

Two changes came out of it:

- The live runner now uses the benchmarked thresholds. Benchmark the thing you
  actually run; a measurement of a configuration you do not deploy is a
  measurement of nothing.
- `judge()` gained a **cost-regression guard**. `C` is the protocol's own
  metric, so a successor that costs more to run must earn the increase: the
  promotion bar is scaled by how much more expensive it is, capped so that a
  circuit at or above twice the incumbent's cost needs three times the gain.
  The first version of this guard was uncapped and blocked *all* learning —
  growing from the 2-gate seed at C=16 to a real policy at C=3,024 reads as
  18,800% more expensive — which is itself a good illustration of why a guard
  gets tested against the benchmark before it ships.

Circuits #4 to #8 are permanent. They are on X Layer and they cannot be
withdrawn, which is the honest cost of having run an unevaluated configuration
with a key attached.

## Limits

- The world is simulated. Swapping in real X Layer events means replacing
  `sample()` and `trueLabel()` in the demo; nothing in `agent.mjs`,
  `induce.mjs` or `evidence.mjs` changes.
- Cost **rises** across generations (108 → 6,174) because the policy genuinely
  gets more complex. Day 2's search minimises C for a given behaviour; it cannot
  make a richer rule as cheap as a cruder one.
- Rules are conjunctions only. A policy needing "two of these five" is expressible
  but clumsy, and would inflate the circuit.
- No drift handling yet: evidence is weighted equally regardless of age, so a
  policy that *should* change over time would be slow to follow.
