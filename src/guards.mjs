// The things that stand between an unattended agent and a drained wallet.
//
// These live in their own module for one reason: they are the only code in the
// project that decides whether money moves, and code that decides that must be
// testable without spending anything. An earlier version of this logic was
// inline in the runner, which is the one file the audit never touched, and both
// of the serious defects an outside review found were in exactly those lines.

/** Is this flag present at all? */
export const flag = (argv, name) => argv.includes(name);

/**
 * The value after `name`, or `fallback`.
 *
 * `indexOf` returning 0 is a real position, not a miss. An earlier version
 * tested `i > 0`, so a flag given FIRST was silently ignored and the default
 * used instead: asking for a spend cap of 0.0001 quietly got you 0.02, two
 * hundred times more, with no warning.
 */
export function opt(argv, name, fallback = null) {
  const i = argv.indexOf(name);
  if (i < 0 || i + 1 >= argv.length) return fallback;
  const v = argv[i + 1];
  // A flag cannot be its own value: `--live --max-spend` means the cap is missing.
  if (typeof v === "string" && v.startsWith("--")) return fallback;
  return v;
}

/**
 * A numeric option that refuses nonsense instead of turning into NaN.
 *
 * Number("abc") is NaN, and every comparison against NaN is false, so a
 * mistyped cap did not merely get ignored: it disabled the check entirely.
 * A guard that fails open on a typo is worse than no guard, because it is
 * documented as protecting you.
 */
export function num(argv, name, fallback) {
  const raw = opt(argv, name, null);
  if (raw === null) return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v)) throw new Error(`${name} needs a number, got "${raw}"`);
  return v;
}

/**
 * May this transaction be paid for?
 *
 * Written as a positive test deliberately. `spent + fee > cap` is false when
 * any operand is NaN, which permits the spend; `<=` is false in the same case,
 * which refuses it. The guard has to fail closed.
 */
export function withinBudget(spent, fee, cap) {
  return Number.isFinite(spent) && Number.isFinite(fee) && Number.isFinite(cap) && spent + fee <= cap;
}
