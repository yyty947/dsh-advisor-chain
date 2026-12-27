// Check that every design-token CSS variable the client uses is still defined by the running host.
// Run with the Electron runtime: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/design-token-check.mjs
import fs from "node:fs";
import path from "node:path";

const client = fs.readFileSync(new URL("../src/client.ts", import.meta.url), "utf8");
const wanted = [...new Set([...client.matchAll(/--dsw-[a-z0-9-]+/g)].map((m) => m[0]))];
const scope = path.join(process.env.DSH_INSTALL_DIR, "..");
const found = new Set();
let scanned = 0;
const walk = (d, depth) => {
  if (depth > 7 || found.size >= wanted.length) return;
  let names = [];
  try { names = fs.readdirSync(d); } catch { return; }
  for (const n of names) {
    if (found.size >= wanted.length) return;
    if (n === "node_modules" || n.endsWith(".map")) continue;
    const p = path.join(d, n);
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.isDirectory()) { walk(p, depth + 1); continue; }
    if (!/\.(css|ts|tsx|js)$/.test(n) || st.size > 3_000_000) continue;
    scanned++;
    let t = "";
    try { t = fs.readFileSync(p, "utf8"); } catch { continue; }
    for (const w of wanted) {
      // Whole-name match: a host that only defines a longer name with the same
      // prefix (--dsw-alias-bg-warn-light) must not count as defining this one.
      if (!found.has(w) && new RegExp(`${w}(?![a-z0-9-])`).test(t)) found.add(w);
    }
  }
};
for (const pkg of fs.readdirSync(scope)) walk(path.join(scope, pkg), 0);
console.log("scanned files:", scanned, "| tokens used by the client:", wanted.length);
const missing = wanted.filter((w) => !found.has(w));
for (const w of wanted) console.log(`${found.has(w) ? "ok      " : "MISSING "} ${w}`);
console.log(missing.length ? `\n${missing.length} token(s) no longer defined by the host` : "\nall tokens still defined by the host");
process.exitCode = missing.length ? 1 : 0;
