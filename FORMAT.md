# tapnet/1 — the TapeOut netlist format

There is no official specification for this. What follows was reverse-engineered
from a real circuit, cross-checked against a community simulator, and then
**verified against X Layer mainnet** — every claim below is covered by a passing
check in `scripts/validate.mjs`.

## The distinction that costs you an afternoon

There are two closely related things, and mixing them up is the first bug everyone hits.

**The file** (`.tapnet`) — used for off-chain storage:

```
0..7     magic   54 41 50 4e 45 54 01 00     "TAPNET", version 1, flags 0
8..11    nIn     uint32be
12..15   nOut    uint32be
16..     the record stream (below)
```

**The on-chain netlist** — what `tapeout()` takes and `netlist(id)` returns — is
**the record stream alone**. No magic, no pin counts, because `nIn` and `nOut`
travel as separate arguments:

```solidity
tapeout(bytes netlist, uint32 inputs, uint32 outputs) payable   // 0x7bd3ac1d
```

Hand a whole file to `tapeout()` and it reverts with `bad opcode`: the contract
reads the magic's first byte, `0x54`, as an instruction. Confirmed on mainnet.

## Records

| Opcode | Gate | Body | Bytes |
|---|---|---|---|
| `0x00` | NAND | `a` u24be, `b` u24be | 7 |
| `0x01` | LATCH | `d` u24be | 4 |
| `0x02` | REF | `cpu` 20B, `id` 8B, `nIns` 1B, `nOuts` 1B, `ins` u24×nIns | 30 + 3·nIns |

REF references another circuit as a sub-circuit. **PoD mining forbids it**, because
a wrapper could inherit area and depth while burning nothing.

## Signal numbering

This is the part that looks wrong until it suddenly doesn't:

```
signal 0          constant 0
signal 1          constant 1
signals 2 .. 2+nIn-1    the inputs
then                    one signal per gate, in record order
```

Those two reserved constants at the bottom are easy to miss, and without them
every operand index reads two too high and valid circuits look like they
reference their own output.

**Outputs are the LAST `nOut` signals.** They are not listed anywhere — which
means a circuit built by hand usually needs buffer gates at the end to move the
intended outputs into the final positions. A buffer is two NANDs, since
`NAND(s,s)` inverts.

## The one asymmetry

- **NAND** may only reference signals produced strictly *before* its own output.
- **LATCH** may reference *any* signal, including ones produced later.

That forward reference is the whole basis of sequential logic: a LATCH presents
the state as it was at the start of the beat, so a later signal feeding back into
it is a register, not a combinational loop. On-chain revert messages distinguish
the two cases (`NAND: future signal` vs `LATCH d out of range`).

## Evaluation

```
a[0] = 0, a[1] = 1
inputs are LSB-first:  bit i lives in byte (i >> 3), at position (i & 7)
NAND:   a[out] = 1 - (a[x] & a[y])
LATCH:  a[out] = state[k]           -- the value held at the start of the beat
                 next state[k] = a[d]
```

`eval(uint256 id, bytes inputs)` (`0x934d06ea`) runs a circuit on chain as a
**free read**, returning bit-packed outputs. Our simulator is checked against it
directly, and matches on every input tried.

## Depth, and why it dominates

```
constants, inputs     depth 0
LATCH output          depth 0      -- this is what cuts feedback paths
NAND                  depth = max(depth of operands) + 1
```

The protocol's cost metric is `C = (g + 6·s) · max(d,1)³`. Depth is **cubic** and
area only linear, so removing one level from the critical path beats removing a
handful of gates. Every search in this project optimises `C`, never gate count.

## Useful selectors (all verified live)

| Selector | Function |
|---|---|
| `0x7bd3ac1d` | `tapeout(bytes,uint32,uint32)` payable — fee `0.0013 OKB` |
| `0x934d06ea` | `eval(uint256,bytes)` → bytes — free |
| `0x3fc4be56` | `netlist(uint256)` → bytes — the stored record stream |
| `0x084d60f1` | `circuitInfo(uint256)` → `[nIn, nOut, nLatch, nNand]` |
| `0x61b8ce8c` | `nextId()` |
| `0xadfb2b69` | `TAPEOUT_FEE()` |
| `0xa94da8a7` | `cpuCount()` on the factory |
| `0x4bc7cbbd` | `cpuAt(uint256)` on the factory |

## Reading the chain

The public X Layer RPC caps `eth_call` batches at **10** and refuses an
`eth_getLogs` range wider than **100 blocks**. Plan any indexer around that, or
pay for a node.

Because `eth_call` is free and the contract returns *named* revert reasons, the
live validator works as a zero-cost oracle: a netlist can be checked against
mainnet before a single wei is spent. `dryRunTapeout()` does exactly that.
