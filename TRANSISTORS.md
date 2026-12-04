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
| Payment token | USD₮0, `0x779ded0c9e1022225f8e0630b35a9b54be713736`, 6 decimals |
| `mint(uint256 id, uint256 amount)` | **1.00 USD₮0 flat per call**, not per transistor |
| `createCPU(string,string,string,uint256,uint256)` | **10.00 USD₮0**, and the creator keeps the supply |

The fee is charged with `transferFrom`, so an `approve` has to land first.

Flat-per-call is worth reading twice. On a processor whose creator left
`mintPrice()` at zero, one dollar buys the entire remaining supply in a single
call — 9,985 transistors on one we checked, 998,622 on another. ANNEAL's three
generations burn 30 between them.

## Which processor ANNEAL uses

**Darwin**, `0xe438c515597a446f305ce52d5aa240ca00db2143`. Renting beats issuing:
one dollar against ten, for a difference that does not show up in the circuits.

It was picked on three readings, not on the name. Its creator left `mintPrice()`
at zero, so the only charge is the protocol's flat dollar. 979,650 of its
1,000,000 transistors are unsold, which is 32,000 times what three generations
burn. And twelve circuits are already taped out on it, which is more than any
other open processor had — a processor nobody uses is a processor that might be
abandoned.

One consequence is worth stating plainly, because it is a cost: the circuit NFTs
mint on Darwin's contract, not on one ANNEAL owns, and anyone minting its
transistors pays Darwin's creator rather than us. For a policy that is meant to
be read and verified by anyone, that changes nothing. `eval(id, bytes)` is a free
deterministic read on any processor.

There is a second consequence inside the code. The runner asks two questions and
they cannot both be asked in the same place:

- *Is this netlist valid?* — asked on `OnlyTestXLayer`, because `tapeout()`
  burns transistors before it validates anything, and the simulation address
  holds 99,989 there and none anywhere else. Ask it on Darwin with an empty
  balance and the answer is "you have no transistors", which says nothing about
  the netlist.
- *Can this account publish it?* — asked on Darwin, which is where it goes.

The answer to the first carries to the second because **every processor on X
Layer runs the same implementation**, `0x977f2178…`. `scripts/validate.mjs`
checks that each run rather than taking it on trust.

## Why this is written down

None of it is documented. `mintPrice()` reports what the processor's creator
charges and says nothing about the protocol's flat fee, and the two are added
somewhere not visible from outside. So the code does not hardcode a price: it
runs the call without an allowance and reads the `needed` field out of the
revert, which is exact and cannot go stale.

```bash
node scripts/transistors.mjs --status --processor 0x…
node scripts/transistors.mjs --mint --processor 0x… --live
node scripts/transistors.mjs --create-cpu --name ANNEAL --symbol ANL --live
```

Without `--live` every one of those simulates and prints what it would cost.
`--max-usdt` caps the spend and is checked before any approval is signed; the
approval is for the exact amount needed, never unlimited, because the agent runs
unattended against a contract we did not write.

## The dead end, kept on purpose

The first processor we targeted, `OnlyTestXLayer`
(`0x839bdd6f…`), is sold out: `minted()` and `supplyCap()` both return 100,000,
and 99,989 of them sit with its creator. That is why every tape-out from this
wallet failed there and why the creator's own circuits went through. It is also
why the runner now checks the transistor balance itself and says so in a
sentence instead of passing the raw revert along.
