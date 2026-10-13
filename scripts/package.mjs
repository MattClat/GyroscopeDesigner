// Builds a standalone, portable copy of the app (like ComfyUI's Windows portable build):
//
//   release/Gyroscope Designer/
//     Start Gyroscope Designer.bat   double-click: starts the server and opens the browser
//     server.mjs                     tiny static web server (no dependencies)
//     node.exe                       the Node.js runtime, so the PC needs nothing installed
//     app/                           the built web app (from `vite build`)
//     README.txt
//
// Only the built app goes in: no source code and nothing else from the project folder.
// Run after `vite build` (npm run package does both). Pass --no-node to leave node.exe out.
import { copyFile, cp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(project, "dist");
const out = join(project, "release", "Gyroscope Designer");
const withNode = !process.argv.includes("--no-node") && process.platform === "win32";

await stat(join(dist, "index.html")).catch(() => {
  console.error("dist/index.html not found: run `npm run build` first (or use `npm run package`).");
  process.exit(1);
});

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp(dist, join(out, "app"), { recursive: true });
await copyFile(join(project, "scripts", "server.mjs"), join(out, "server.mjs"));
if (withNode) await copyFile(process.execPath, join(out, "node.exe"));

const bat = `@echo off
title Gyroscope Designer
cd /d "%~dp0"
rem Use the Node.js runtime in this folder if it's here, otherwise an installed one.
set "NODE=node"
if exist "%~dp0node.exe" set "NODE=%~dp0node.exe"
"%NODE%" --version >nul 2>&1
if errorlevel 1 (
  echo Node.js was not found. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
"%NODE%" "%~dp0server.mjs"
pause
`;
await writeFile(join(out, "Start Gyroscope Designer.bat"), bat.replace(/\n/g, "\r\n"));

const pkg = JSON.parse(await (await import("node:fs/promises")).readFile(join(project, "package.json"), "utf8"));
const now = new Date();
const two = (n) => String(n).padStart(2, "0");
const built = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`;
const readme = `Gyroscope Designer ${pkg.version ?? ""} (built ${built})

Start:  double-click "Start Gyroscope Designer.bat".
        A console window opens (that's the app's little web server) and your browser
        opens http://localhost:5173. Close the console window to stop the app.

Your designs are saved inside your browser automatically (per browser, at that address).
Use File > Save in the app to keep a .json copy of a design.

This folder is self-contained: copy or move it anywhere. ${withNode ? "It includes node.exe, so nothing needs installing." : "It needs Node.js installed (https://nodejs.org)."}

If the page stays blank: some antivirus web shields (Avast) block one of the app's files.
Add a website exception for  http://localhost:5173/*  and reload.
`;
await writeFile(join(out, "README.txt"), readme.replace(/\n/g, "\r\n"));

console.log(`Packaged to ${out}${withNode ? " (with node.exe)" : ""}`);
