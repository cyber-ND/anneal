# What tape-out actually costs

`TAPEOUT_FEE()` returns 0.0013 OKB and that number is true, but it is not the
price. It is the smaller half of it.

Our wallet had OKB and a valid netlist and still could not publish. The node
returned eight bytes and nothing else:

```
0x03dee4c5  ERC1155InsufficientBalance(address,uint256,uint256,uint256)
            (0xa207…99cc, balance 0, needed 6, id 0)
```

Six was the gate count of the circuit we were trying to publish. **`tapeout()`
burns one ERC-1155 "transistor" per NAND gate**, and it burns them before it
looks at the fee, so an account that is short of them never gets as far as a
message about money.

## Where transistors come from

Every processor issues its own supply through a companion ERC-1155, which the
processor exposes as `transistors()`. They are not bought with OKB:

| | |
|---|---|
| Payment token | **BEM**, `0x60e62efa9405d6873c5deabd4e6cc91c25363952`, 8 decimals |
| `mint(uint256 id, uint256 amount)` | **0.01 BEM flat per call**, not per transistor |
| `createCPU(string,string,string,uint256,uint256)` | **0.10 BEM**, and the creator keeps the supply |

The fee is charged with `transferFrom`, so an `approve` has to land first.

Flat-per-call is worth reading twice. On a processor whose creator left
`mintPrice()` at zero, 0.01 BEM buys the entire remaining supply in a single
call — 979,650 transistors on the one ANNEAL uses. Its three generations burn
30 between them.

## How the token was identified, after getting it wrong

The first version of this file named USD₮0, confidently, with an address. It was
wrong, and the way it was wrong is the useful part.

The reasoning was: find a real transistor mint on chain, read the ERC-20
`Transfer` in its receipt, and that is the payment. The mint found happened to
be an ERC-4337 bundle, so its receipt carried a paymaster's USD₮0 transfer that
had nothing to do with the mint. One log, one plausible story, one wrong answer
— and nothing about reading more logs would have caught it.

What caught it was perturbation. Approve the candidate token, then ask the chain
the same question again:

```
before approve:  ERC20InsufficientAllowance(0x7015…, allowance 0, needed 1000000)
after approve:   ERC20InsufficientBalance  (0x7898…, balance 0,   needed 1000000)
```

The error moved. Only the token actually being charged can do that, so the
approval I had just sent had to be on the right contract. The cost of the test
was one transaction and about a thousandth of a cent.

BEM is also the only ERC-20 address constant in the processor implementation,
appearing three times — which is corroboration, not proof, and would not have
been enough on its own.

## Which processor ANNEAL uses

Its own. `createCPU` costs 0.10 BEM against 0.01 BEM to mint on someone else's,
and at the time of writing that is about seventy cents against seven — a gap
small enough that owning the silicon the policy runs on is worth it.

**Creating a processor does not give you its transistors.** That is worth
stating because it is the opposite of what the name suggests, and because
assuming otherwise would have left us owning a processor we could not publish
to. Five live processors were checked and every one of their creators holds
zero; the supply sits unminted until somebody pays the flat fee for it. So the
sequence is create, then immediately mint the whole supply — the second step
also closes the window in which anyone else could mint it out from under us for
0.01 BEM, since `mintPrice` is set to zero and a price set now would be a price
we pay to stock our own shelves.

Darwin, `0xe438c515…`, was the processor picked when renting looked like the
plan: `mintPrice()` at zero, 979,650 transistors unsold, and twelve circuits
already taped out on it. It stays in the notes as the fallback.

It was picked on three readings, not on the name. Its creator left `mintPrice()`
at zero, so the only charge is the protocol's flat dollar. 979,650 of its
1,000,000 transistors are unsold, which is 32,000 times what three generations
burn. And twelve circuits are already taped out on it, which is more than any
other open processor had — a processor nobody uses is a processor that might be
abandoned.

There is a consequence inside the code, and it outlives the choice of processor. The runner asks two questions and
they cannot both be asked in the same place:

- *Is this netlist valid?* — asked on `OnlyTestXLayer`, because `tapeout()`
  burns transistors before it validates anything, and the simulation address
  holds 99,989 there and none anywhere else. Ask it on Darwin with an empty
  balance and the answer is "you have no transistors", which says nothing about
  the netlist.
- *Can this account publish it?* — asked on the processor it actually goes to.

The answer to the first carries to the second because **every processor on X
Layer runs the same implementation**, `0x977f2178…`. `scripts/validate.mjs`
checks that each run rather than taking it on trust.

## Why this is written down

None of it is documented. `mintPrice()` reports what the processor's creator
charges and says nothing about the protocol's flat fee. The two add up as
`needed = 1,000,000 + mintPrice × amount`, which was worked out by sweeping
amounts against four processors, not read anywhere. So the code does not hardcode a price: it
runs the call without an allowance and reads the `needed` field out of the
revert, which is exact and cannot go stale.

```bash
node scripts/transistors.mjs --status --processor 0x…
node scripts/transistors.mjs --mint --processor 0x… --live
node scripts/transistors.mjs --create-cpu --name ANNEAL --symbol ANL --live
```

Without `--live` every one of those simulates and prints what it would cost.
`--max-pay` caps the spend and is checked before any approval is signed; the
approval is for the exact amount needed, never unlimited, because the agent runs
unattended against a contract we did not write.

## The dead end, kept on purpose

The first processor we targeted, `OnlyTestXLayer`
(`0x839bdd6f…`), is sold out: `minted()` and `supplyCap()` both return 100,000,
and 99,989 of them sit with its creator. That is why every tape-out from this
wallet failed there and why the creator's own circuits went through. It is also
why the runner now checks the transistor balance itself and says so in a
sentence instead of passing the raw revert along.
