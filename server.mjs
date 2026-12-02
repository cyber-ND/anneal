// Production static server for the ANNEAL console.
//
// Zero dependencies, like the rest of the project. It serves ui/ and nothing
// else: there is no API, because the page talks to X Layer directly from the
// browser. In the end this page is meant to live on DeWEB, where there is no
// server at all; this exists so it can also be reached at an ordinary domain.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize, extname } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "ui");
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "0.0.0.0";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }

    // Resolve inside ROOT only. normalize() collapses any ../ before we join.
    const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    let file = join(ROOT, rel === "/" || rel === "." ? "index.html" : rel);
    if (!file.startsWith(ROOT)) {
      res.writeHead(403).end("forbidden");
      return;
    }

    let info = await stat(file).catch(() => null);
    if (info && info.isDirectory()) {
      file = join(file, "index.html");
      info = await stat(file).catch(() => null);
    }
    if (!info) {
      // Single page: unknown paths fall back to the console itself.
      file = join(ROOT, "index.html");
    }

    const body = await readFile(file);
    const ext = extname(file);
    res.writeHead(200, {
      "Content-Type": TYPES[ext] || "application/octet-stream",
      // The page is one file and changes on every deploy, so it is not cached;
      // everything beside it is content-addressed enough to cache briefly.
      "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    res.end(body);
  } catch (e) {
    res.writeHead(500, { "Content-Type": "text/plain" }).end("server error");
  }
}).listen(PORT, HOST, () => {
  console.log(`ANNEAL console on http://${HOST}:${PORT}`);
});
