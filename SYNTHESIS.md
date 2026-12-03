# The synthesis engine

Turns "what the policy should decide" into the cheapest circuit that provably
decides it. Day 2 of ANNEAL.

## What it optimises

Not gate count. The protocol's metric is

```
C = (gates + 6*latches) * max(depth, 1)^3
```

Depth is **cubic**, area only linear. One level off the critical path is worth
more than a dozen gates, so every structural choice here is made against `C`.

## Pipeline

```
truth table
   -> cover          Espresso-style: expand an uncovered minterm into a prime
                     implicant, repeat. Expansion order is randomised, so
                     different seeds give genuinely different covers.
   -> shape          sop / sop-complement / shannon
   -> fold           how wide terms are combined: halves, or shallowest-first
   -> emit           hash-consed NAND graph -> tapnet records
   -> PROVE          every input, every output, before the result counts
```

Nothing is ever returned unverified. A candidate that fails the exhaustive check
is discarded and counted, not repaired.

### Shapes

| Shape | Structure | Wins when |
|---|---|---|
| `sop` | two-level NAND-NAND | the onset is small and regular |
| `sop-complement` | cover `¬f`, invert | **f is mostly true** — the common case for a policy that usually allows |
| `shannon` | memoised cofactor split, mapped to muxes | the function has heavy shared structure (parity, comparators) |

`sop-complement` is the one that matters for real policies. A rule that blocks
5% of traffic has an onset covering 95% of the input space; covering the *blocks*
instead is dramatically cheaper. On the 12-feature risk policy that single choice
is the difference between `C = 923,644` and `C = 16,767`.

### Folding

A wide AND can be folded down the middle or shallowest-first. Operands never
arrive at equal depth, so shallowest-first (Huffman style) usually shortens the
critical path — **usually**. It helped `compare4` and hurt `parity5`, so it is a
choice the search makes per function rather than a rule.

## The search learns where to look

Strategies are arms of a bandit (UCB). Each is tried once, then the remaining
budget goes where the returns are, with an exploration term so a slow starter can
recover.

This was not decoration. Going from 3 strategies to 6 under plain round-robin made
results **worse** — `compare4` regressed from `C = 141,750` to `162,000`, because
half the budget was being spent on shapes that cannot work for that function.
The same 48 iterations under the bandit reach `111,375`.

That figure is the best of twenty seeds, and it is not typical: across seeds 1
to 20 the median result is `145,125` and eighteen of the twenty do worse than
`111,375`. The demo pins `seed: 7`. parity5 and the risk policy were identical
on all twenty seeds, so compare4 is the one benchmark here where the headline
flatters the method, and it is quoted above as a best case rather than an
expected one.

You can watch it decide. On the risk policy it spends 20 pulls on
`sop-complement+balanced` and starves `shannon` to 3. On `parity5` it does the
exact opposite.

## Results

48 iterations per circuit. Baseline is one `sop` pass with no search.

| Circuit | Baseline C | Best C | Gain | Result | Winner |
|---|---|---|---|---|---|
| xor2 | 135 | 135 | — | 5g / d3 | sop |
| majority3 | 384 | 384 | — | 6g / d4 | sop |
| parity5 | 180,154 | 18,954 | 89% | 26g / d9 | shannon |
| adder3 (sum + carry) | 8,575 | 2,125 | 75% | 17g / d5 | shannon |
| compare4 (a > b) | 206,518 | 111,375 | 46% | 33g / d15 | shannon+balanced |
| risk policy (12 features) | 923,644 | 16,767 | **98%** | 23g / d9 | sop-complement+balanced |

Every row proven over its entire input space — 4,096/4,096 inputs for the risk
policy. `xor2` and `majority3` show no gain because the baseline already finds
the best circuit these strategies can express; reporting that honestly matters
more than padding the table.

The risk policy netlist is **161 bytes**, and X Layer accepts it on a dry run.
Tape-out would cost 0.0013 OKB.

## Known limits

- The cover is greedy, not exact. A true minimum SOP would need Quine-McCluskey
  plus Petrick, which does not scale past small inputs. We trade optimality for
  the ability to run many randomised attempts.
- Exhaustive proof caps at 22 inputs (4M rows). Beyond that this approach needs
  a SAT-based equivalence check instead, and the "we proved it" claim has to be
  qualified.
- `compare4` stays at depth 15. Arithmetic comparison wants a carry structure
  none of these three shapes expresses well. A dedicated adder/comparator shape
  is the obvious next strategy to add.
