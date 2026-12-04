// Transistors: the thing tape-out actually spends.
//
// The whole project was blocked for a day on a wrong assumption, so the finding
// is written down here rather than in a commit message. `tapeout()` charges a
// fee in OKB, but before it charges anything it BURNS one ERC-1155 "transistor"
// per NAND gate in the netlist. A wallet with plenty of OKB and no transistors
// gets `ERC1155InsufficientBalance(you, 0, gates, 0)` and no explanation.
//
// Transistors are not bought with OKB either. Every processor issues its own
// supply through a companion ERC-1155, and minting from it is paid in BEM
// (0x60e62efa…, 8 decimals), pulled with transferFrom, so it needs an approval
// first. The fee is flat per CALL, not per transistor: on a processor whose
// creator set mintPrice to zero, 0.01 BEM buys the entire remaining supply.
//
// I first named the wrong token here. A real mint transaction turned out to be
// an ERC-4337 bundle, and I read the paymaster's USD₮0 transfer as the payment.
// The right method is perturbation, not inference: approve the candidate token
// and see whether the revert changes. Approving BEM moved the error from
// ERC20InsufficientAllowance to ERC20InsufficientBalance in the same block,
// which no amount of log-reading could have argued with. BEM is the only ERC-20
// address constant in the processor implementation, and it appears three times.

export const PAYMENT = "0x60e62efa9405d6873c5deabd4e6cc91c25363952";  // BEM
export const PAYMENT_DECIMALS = 8;
export const PAYMENT_SYMBOL = "BEM";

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

// OpenZeppelin's two "you cannot pay" errors. Both carry (who, has, needed) in
// that order, so the price is in the same place either way — and which one you
// get depends only on whether the approval has landed yet, not on the price.
export const INSUFFICIENT_ALLOWANCE = "fb8f41b2";  // ERC20InsufficientAllowance
export const INSUFFICIENT_BALANCE = "e450d38c";    // ERC20InsufficientBalance

const pad = (s, n = 64) => s.padStart(n, "0");
const word = n => pad(BigInt(n).toString(16));
const addrWord = a => pad(a.replace(/^0x/, "").toLowerCase());

/**
 * How much BEM a call needs, read from the revert it produces.
 *
 * Asking the contract outright is not possible: mintPrice() reports what the
 * processor's creator charges and says nothing about the protocol's own flat
 * fee, and the two are added somewhere we cannot see. Running the call without
 * an allowance and reading the `needed` field out of the error is exact, costs
 * nothing, and cannot drift out of date the way a hardcoded constant would.
 */
export function neededFromRevert(data) {
  const d = String(data || "").replace(/^0x/, "");
  const sel = d.slice(0, 8);
  if (sel !== INSUFFICIENT_ALLOWANCE && sel !== INSUFFICIENT_BALANCE) return null;
  if (d.length < 200) return null;
  return BigInt("0x" + d.slice(136, 200));
}

/** Which of the two it was: "allowance", "balance", or null for anything else. */
export function shortfallKind(data) {
  const sel = String(data || "").replace(/^0x/, "").slice(0, 8);
  return sel === INSUFFICIENT_ALLOWANCE ? "allowance"
       : sel === INSUFFICIENT_BALANCE ? "balance" : null;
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

/**
 * Human-readable BEM. Integer maths: 1e-8 of a token is a real amount, and the
 * fee is 1e-2, so a float here would be rounding the actual price.
 */
export function amount(units) {
  const n = BigInt(units);
  const whole = n / 100000000n, frac = (n % 100000000n).toString().padStart(8, "0");
  return `${whole}.${frac.replace(/0+$/, "").padEnd(2, "0")} ${PAYMENT_SYMBOL}`;
}
