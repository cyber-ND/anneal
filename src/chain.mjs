// Minimal read-only X Layer client. No dependencies: everything here is one
// eth_call away, and eth_call is free, so the live contract doubles as a
// zero-cost oracle for checking netlists before any money is spent.
//
// Public X Layer RPC limits, measured: eth_call batches cap at 10 per request
// and eth_getLogs refuses a range wider than 100 blocks.

export const XLAYER = {
  chainId: 196,
  rpc: "https://rpc.xlayer.tech",
  factory: "0x1f09daefa827f02cbb40967cc91b259763760761",
  opener: "0x536add8f30f03b69f6fbf29d425a816a0dc50106",
  siteRegistry: "0xd6efb7adcc9c83dc4924ad56f6a8e4e969b9adb6",
  domainBinding: "0x68809fd2fb343aa57d0aeb7f33defe477c9666f9",
  maxBatch: 10,
  maxLogRange: 100,
};

// Selectors are keccak256(signature)[0..4], each confirmed against the live
// contracts rather than taken from documentation (there is none).
export const SEL = {
  evalBytes: "934d06ea",   // eval(uint256,bytes)
  tapeout: "7bd3ac1d",     // tapeout(bytes,uint32,uint32)
  circuitInfo: "084d60f1", // circuitInfo(uint256)
  nextId: "61b8ce8c",      // nextId() — misnamed: returns the COUNT, and ids run 1..count
  ownerOf: "6352211e",     // ownerOf(uint256)
  name: "06fdde03",        // name()
  cpuCount: "a94da8a7",    // cpuCount()
  cpuAt: "4bc7cbbd",       // cpuAt(uint256)
  isCPU: "5f5a364f",       // isCPU(address)
  netlist: "3fc4be56",     // netlist(uint256) -> the bare record stream
  tapeoutFee: "adfb2b69",  // TAPEOUT_FEE()
};

const hex = b => Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
const pad = (s, n = 64) => s.padStart(n, "0");
export const u256 = n => pad(BigInt(n).toString(16));

export function encodeBytesArg(bytes) {
  const body = hex(bytes);
  const padded = body.padEnd(Math.ceil(body.length / 64) * 64, "0");
  return u256(bytes.length) + padded;
}

export function decodeBytesReturn(ret) {
  const h = ret.replace(/^0x/, "");
  if (h.length < 128) return new Uint8Array(0);
  const len = parseInt(h.slice(64, 128), 16);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = parseInt(h.slice(128 + i * 2, 130 + i * 2), 16);
  return out;
}

/** Decode a Solidity Error(string) revert payload, so the contract's own words surface. */
export function revertReason(err) {
  const d = err && err.data;
  if (typeof d === "string" && d.startsWith("0x08c379a0")) {
    const h = d.slice(10);
    try {
      const len = parseInt(h.slice(64, 128), 16);
      let s = "";
      for (let i = 0; i < len; i++) s += String.fromCharCode(parseInt(h.slice(128 + i * 2, 130 + i * 2), 16));
      return s;
    } catch { /* fall through */ }
  }
  return (err && err.message) || String(err);
}

let nextRpcId = 1;
export async function rpc(method, params, url = XLAYER.rpc) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextRpcId++, method, params }),
  });
  const j = await res.json();
  if (j.error) { const e = new Error(j.error.message); e.data = j.error.data; e.code = j.error.code; throw e; }
  return j.result;
}

export const call = (to, data, extra = {}) =>
  rpc("eth_call", [{ to, data: data.startsWith("0x") ? data : "0x" + data, ...extra }, "latest"]);

/** Run a circuit on chain. Free, deterministic, and the ground truth our
 *  local simulator is checked against. */
export async function evalOnChain(processor, id, inputBytes) {
  const data = SEL.evalBytes + u256(id) + u256(0x40) + encodeBytesArg(inputBytes);
  return decodeBytesReturn(await call(processor, data));
}

/** circuitInfo(id) -> [nIn, nOut, nLatch, nNand], confirmed against stored netlists. */
export async function circuitInfo(processor, id) {
  const ret = await call(processor, SEL.circuitInfo + u256(id));
  const h = ret.replace(/^0x/, "");
  const w = [];
  for (let i = 0; i + 64 <= h.length; i += 64) w.push(Number(BigInt("0x" + h.slice(i, i + 64))));
  return { nIn: w[0], nOut: w[1], nLatch: w[2], nNand: w[3], words: w };
}

/** The circuit's stored netlist: records only, exactly what tapeout() was given. */
export const getNetlist = async (processor, id) =>
  decodeBytesReturn(await call(processor, SEL.netlist + u256(id)));

/**
 * How many circuits a processor has minted.
 *
 * The contract's own name for this is nextId(), which is wrong in a way that
 * costs you the newest circuit: ids start at 1 and run up to and INCLUDING
 * this number. Treating it as an exclusive bound silently hides whichever
 * circuit was taped out most recently — the live one.
 */
export const circuitCount = async processor => Number(BigInt(await call(processor, SEL.nextId)));
export const nextId = circuitCount;   // the old name, kept so callers still work
export const tapeoutFee = async processor => BigInt(await call(processor, SEL.tapeoutFee));

/**
 * Ask the chain whether a netlist would be accepted, without spending anything.
 * `from` must be an address holding at least the fee, because eth_call still
 * checks the balance when a value is attached — it is only ever read here.
 */
export async function dryRunTapeout(processor, netlist, nIn, nOut, from, fee) {
  const data = SEL.tapeout + u256(0x60) + u256(nIn) + u256(nOut) + encodeBytesArg(netlist);
  try {
    const ret = await call(processor, data, { from, value: "0x" + fee.toString(16) });
    return { accepted: true, returned: ret };
  } catch (e) {
    return { accepted: false, reason: revertReason(e) };
  }
}
