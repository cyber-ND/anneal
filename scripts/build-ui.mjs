// Build ui/index.html from ui/app.html.
//
// The page ships the REAL engine, not a reimplementation of it. These are the
// same files the test suite runs; the only change is stripping module syntax so
// they can be inlined. If the engine changes, the page changes with it, which is
// the whole reason a visitor can be told the circuit on screen is genuine.
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = p => readFileSync(join(here, "../src/", p), "utf8");

// Dependency order. Each module only uses names defined above it.
const MODULES = [
  "tapnet.mjs", "sim.mjs", "cost.mjs", "verify.mjs",
  "boolean.mjs", "ir.mjs", "synth.mjs", "search.mjs",
  "evidence.mjs", "induce.mjs", "xlayer-features.mjs",
];

const strip = code => code
  .replace(/^\s*import\s[\s\S]*?from\s*["'][^"']+["']\s*;?\s*$/gm, "")
  .replace(/^export\s+/gm, "");

const EXPORTS = [
  "decode", "decodeBody", "encode", "encodeBody", "Builder", "OP", "index", "netlistLines",
  "simulate", "evaluate", "bitsOf", "packBits", "unpackBits", "truthTable",
  "depths", "criticalDepth", "area", "cost", "report", "quality", "LAMBDA", "BETA",
  "proveEquivalent", "proveSame",
  "tableFrom", "complement", "cover", "literalsOf",
  "IR", "rng", "sop", "sopComplement", "shannon", "synthesize", "STRATEGIES",
  "search", "searchIter", "matches",
  "EvidenceStore", "induce", "describeRule", "pending",
  "extract", "netBenefit", "FEATURES", "N_FEATURES",
];

const body = MODULES.map(m => `/* ===== ${m} ===== */\n${strip(src(m)).trim()}`).join("\n\n");
const engine = `(function(){\n"use strict";\n${body}\n\nwindow.ENGINE = { ${EXPORTS.join(", ")} };\n})();`;

const data = readFileSync(join(here, "../ui/data.json"), "utf8");
const page = readFileSync(join(here, "../ui/app.html"), "utf8")
  .replace("__ENGINE__", () => engine)
  .replace("__DATA__", () => data);

const out = join(here, "../ui/index.html");
writeFileSync(out, page);

// dist/ is what gets published: the page and nothing else. Serving ui/ whole
// would also expose app.html, which still has its placeholders in it and would
// render as a broken page, plus the local dev server's source.
const dist = join(here, "../dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
writeFileSync(join(dist, "index.html"), page);

// The favicon is inlined in the page as a data URI, so the site stays one file
// and needs no second request. This PNG is only for the places that refuse an
// SVG: the iOS home screen, and link previews in chat apps.
copyFileSync(join(here, "../brand/anneal-logo-256.png"), join(dist, "icon-256.png"));
writeFileSync(join(dist, "_headers"), [
  "/*",
  "  X-Content-Type-Options: nosniff",
  "  Referrer-Policy: no-referrer",
  "  X-Frame-Options: SAMEORIGIN",
  "",
  "/index.html",
  "  Cache-Control: no-cache",
  "",
].join("\n"));
console.log(`engine ${(engine.length / 1024).toFixed(0)} KB, data ${(data.length / 1024).toFixed(0)} KB, page ${(page.length / 1024).toFixed(0)} KB`);
console.log(`written ${out}`);
console.log(`published copy in dist/ (${["index.html","_headers"].join(", ")})`);
