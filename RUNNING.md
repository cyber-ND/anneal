# Running the agent

ANNEAL is meant to run unattended. The loop watches X Layer, feeds every
transaction it sees to the agent, and when the agent concludes its own policy is
wrong it synthesises a better circuit, proves it over all 4,096 inputs, and
tapes it out itself. Nobody approves anything.

## Without a key

Everything except the final broadcast:

```
node scripts/run-agent.mjs --once
```

Works on a fresh clone with nothing configured: it defaults to the open
`OnlyTestXLayer` processor. It reads real blocks, learns, proposes a generation,
proves it differs from the live one, and asks the contract whether the netlist
would be accepted. Then it stops, because it cannot sign. This is the right way
to watch it work.

## With a key

1. Create a wallet you will keep. The address that signs `tapeout()` **owns the
   circuit NFTs permanently**.
2. Put the key in `.env` yourself. See `.env.example`. Do not paste it anywhere
   else.
3. Fund the wallet on X Layer (chain 196) with **two** things:
   - about 0.05 OKB, for the 0.0013 OKB tape-out fee and gas;
   - about 0.05 BEM (`0x60e62efa9405d6873c5deabd4e6cc91c25363952`, 8 decimals),
     which buys the transistors `tapeout()` burns. 0.01 BEM buys the whole
     remaining supply of the processor this is set up for, which is Darwin
     (`0xe438c515…`). [TRANSISTORS.md](TRANSISTORS.md) explains why this is not
     optional and is documented nowhere else.
4. Buy the transistors once:

```
node scripts/transistors.mjs --status --processor 0x…        # look first
node scripts/transistors.mjs --mint --processor 0x… --live   # then buy
```

5. Run it:

```
node scripts/run-agent.mjs --live --interval 300
```

## Guards

Three things stand between "autonomous" and "a bug that empties a wallet".

| Guard | What it does |
|---|---|
| `--live` | Required to broadcast. Without it, everything runs for real except the last step. |
| `--max-spend` | Hard cap in OKB across the life of the state file. Default 0.02. A value that is not a number makes it refuse to start, rather than silently disabling the cap. |
| `eth_call` first | Every tape-out is simulated before it is sent, so a netlist the contract would reject costs nothing to discover. |

The runner also refuses to start if the key in `.env` controls a different
address than `ANNEAL_ADDRESS` claims, and it rolls the generation back rather
than letting the site claim a policy that is not on chain.

## Options

| Flag | Default | Meaning |
|---|---|---|
| `--live` | off | Actually broadcast transactions |
| `--once` | off | One cycle, then exit |
| `--interval` | 300 | Seconds between cycles |
| `--blocks` | 400 | Most blocks to read per cycle |
| `--confirmations` | 12 | How far back from the tip to stay |
| `--max-spend` | 0.02 | Total OKB this state file may ever spend |
| `--penalty` | 5 | How much worse a wrongly blocked transaction is than a missed revert |

## State

`state/agent.json` holds the block cursor, the evidence, the address counters
and what has been minted. It is gitignored. Delete it to start the agent over;
keep it and a restart resumes with its memory intact, which matters because
features like "this contract has reverted before" are worth nothing to an agent
that forgets every address on restart.

## As a service

`.dockerignore` excludes `.env` and every other file that could sign. Check it
is still there before you build: the Dockerfile copies the whole tree, so a key
that is not excluded ends up inside the image and `--env-file` at run time does
not undo that. `node scripts/audit.mjs` fails if those lines go missing.

```
docker build -t anneal:latest .
docker run -d --name anneal-agent --restart unless-stopped \
  --env-file .env -v "$PWD/state:/app/state" \
  anneal:latest node scripts/run-agent.mjs --live --interval 300
```
