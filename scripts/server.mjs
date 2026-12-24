// Tiny static web server for the built app (no dependencies), in the spirit of ComfyUI's launcher:
// serves the app on http://localhost:5173 and opens the browser. Close the window (or Ctrl+C) to stop.
//
//   node server.mjs [app folder]        default: ./app next to this file
//   PORT=5180 node server.mjs           another port
//   NO_BROWSER=1 node server.mjs        don't open the browser
import { exec } from "node:child_process";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] ?? join(here, "app"));
const port = Number(process.env.PORT ?? 5173);
// the same address the dev server uses, so saved designs (kept per address by the browser) and any
// antivirus exception for http://localhost:5173 carry over
const url = `http://localhost:${port}/`;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

async function fileFor(pathname) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const full = normalize(join(root, rel));
  if (full !== root && !full.startsWith(root + sep)) return null; // no escaping the app folder
  try {
    const st = await stat(full);
    if (st.isFile()) return { full, size: st.size };
    if (st.isDirectory()) {
      const index = join(full, "index.html");
      const si = await stat(index);
      return { full: index, size: si.size };
    }
  } catch {
    /* not found */
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = new URL(req.url ?? "/", url).pathname;
  } catch {
    // a malformed address must not take the server down
    res.writeHead(400).end("Bad request");
    return;
  }
  let f = await fileFor(pathname);
  // single-page app: unknown paths without a file extension get the app itself
  if (!f && !extname(pathname)) f = await fileFor("/index.html");
  if (!f || (req.method !== "GET" && req.method !== "HEAD")) {
    res.writeHead(f ? 405 : 404, { "content-type": "text/plain; charset=utf-8" });
    res.end(f ? "Method not allowed" : "Not found");
    return;
  }
  const hashed = /[.-][A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(f.full) && !f.full.endsWith("index.html");
  res.writeHead(200, {
    "content-type": TYPES[extname(f.full).toLowerCase()] ?? "application/octet-stream",
    "content-length": f.size,
    // file names with a content hash never change; index.html always revalidates (new versions show up)
    "cache-control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (req.method === "HEAD") return res.end();
  createReadStream(f.full).pipe(res);
});

function openBrowser() {
  if (process.env.NO_BROWSER) return;
  const cmd = process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => undefined);
}

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.log(`Port ${port} is already in use: Gyroscope Designer (or the dev server) is probably already running.`);
    console.log(`Opening ${url}`);
    openBrowser();
    setTimeout(() => process.exit(0), 1500);
    return;
  }
  console.error(err);
  process.exit(1);
});

stat(join(root, "index.html"))
  .then(() =>
    server.listen(port, "localhost", () => {
      console.log("");
      console.log("  Gyroscope Designer is running at " + url);
      console.log("  Your designs are saved in the browser automatically.");
      console.log("  Close this window (or press Ctrl+C) to stop it.");
      console.log("");
      openBrowser();
    }),
  )
  .catch(() => {
    console.error(`No app found in ${root} (missing index.html). Run "npm run package" in the project first.`);
    process.exit(1);
  });
