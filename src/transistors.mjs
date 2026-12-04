// Transistors: the thing tape-out actually spends.
//
// The whole project was blocked for a day on a wrong assumption, so the finding
// is written down here rather than in a commit message. `tapeout()` charges a
// fee in OKB, but before it charges anything it BURNS one ERC-1155 "transistor"
// per NAND gate in the netlist. A wallet with plenty of OKB and no transistors
// gets `ERC1155InsufficientBalance(you, 0, gates, 0)` and no explanation.
//
// Transistors are not bought with OKB either. Every processor issues its own
// supply through a companion ERC-1155, and minting from it is paid in USD₮0
// (0x779ded0c…, 6 decimals), pulled with transferFrom, so it needs an approval
// first. The fee is flat per CALL, not per transistor: on a processor whose
// creator set mintPrice to zero, one dollar buys the entire remaining supply.
//
// Creating your own processor costs ten dollars and hands you its whole supply.

export const USDT0 = "0x779ded0c9e1022225f8e0630b35a9b54be713736";
export const USDT0_DECIMALS = 6;

export const TSEL = {
  mint: "1b2ef1ca",        // mint(uint256,uint256)
  mintPrice: "6817c76c",   // mintPrice()
  minted: "4f02c420",      // minted()
  supplyCap: "8f770ad0",   // supplyCap()
  transistors: "6fbd1719", // transistors() on a processor
  balanceOf: "00fdd58e",   // balanceOf(address,uint256) — ERC-1155
  createCPU: "47f9b5fd",   // createCPU(string,string,string,uint256,uint256)
  approve: "095ea7b3",     // approve(address,uint256)
  allowance: "dd62ed3e",   // allowance(address,address)
  erc20BalanceOf: "70a08231",
};

/** OpenZeppelin's ERC20InsufficientAllowance(address,uint256,uint256). */
export const INSUFFICIENT_ALLOWANCE = "fb8f41b2";

const pad = (s, n = 64) => s.padStart(n, "0");
const word = n => pad(BigInt(n).toString(16));
const addrWord = a => pad(a.replace(/^0x/, "").toLowerCase());

/**
 * How much USD₮0 a call needs, read from the revert it produces.
 *
 * Asking the contract outright is not possible: mintPrice() reports what the
 * processor's creator charges and says nothing about the protocol's own flat
 * fee, and the two are added somewhere we cannot see. Running the call without
 * an allowance and reading the `needed` field out of the error is exact, costs
 * nothing, and cannot drift out of date the way a hardcoded constant would.
 */
export function neededFromRevert(data) {
  const d = String(data || "").replace(/^0x/, "");
  if (d.slice(0, 8) !== INSUFFICIENT_ALLOWANCE || d.length < 200) return null;
  return BigInt("0x" + d.slice(136, 200));
}

export const mintData = (id, amount) => "0x" + TSEL.mint + word(id) + word(amount);
export const approveData = (spender, value) => "0x" + TSEL.approve + addrWord(spender) + word(value);
export const allowanceData = (owner, spender) => "0x" + TSEL.allowance + addrWord(owner) + addrWord(spender);
export const erc20BalanceData = owner => "0x" + TSEL.erc20BalanceOf + addrWord(owner);
export const balanceData = (owner, id) => "0x" + TSEL.balanceOf + addrWord(owner) + word(id);

/** ABI-encode createCPU(string,string,string,uint256,uint256). */
export function createCPUData(name, symbol, story, supply, mintPrice) {
  const parts = [name, symbol, story].map(s => new TextEncoder().encode(s));
  const hex = b => Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
  let off = 5 * 32;
  const offsets = [];
  for (const b of parts) {
    offsets.push(off);
    off += 32 + Math.ceil(b.length / 32) * 32;
  }
  let data = offsets.map(word).join("") + word(supply) + word(mintPrice);
  for (const b of parts) data += word(b.length) + hex(b).padEnd(Math.ceil(b.length / 32) * 64, "0");
  return "0x" + TSEL.createCPU + data;
}

/** Human-readable USD₮0. Integer maths, because 1e-6 of a dollar is a real amount. */
export function usd(units) {
  const n = BigInt(units);
  const whole = n / 1000000n, frac = (n % 1000000n).toString().padStart(6, "0");
  return `${whole}.${frac.replace(/0+$/, "").padEnd(2, "0")}`;
}
