// Read-only diagnostic: decode this session's zstd log and report facts about
// the latest second_opinion calls — never writes or modifies the log.
// Usage: node diag-session.mjs <session.v4.jsonl.zstd>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname } from "node:path";
import { execFileSync } from "node:child_process";

const logPath = process.argv[2];
if (!logPath) { console.error("usage: node diag-session.mjs <log>"); process.exit(2); }

// zstd: prefer the DSH runtime's own copy, else a zstd binary on PATH.
let text;
try {
  const req = createRequire(join(process.env.DSH_RUNTIME ?? "", "x.js"));
  const zstd = req("@deepseek-ai/zstd-binding");
  text = zstd.decompress(readFileSync(logPath)).toString("utf8");
} catch {
  text = execFileSync("zstd", ["-dc", logPath], { encoding: "utf8", maxBuffer: 1 << 30 });
}

const lines = text.split("\n").filter(Boolean);
console.log("events:", lines.length);

let lastArgs = null;
const calls = [];
for (const line of lines) {
  let e;
  try { e = JSON.parse(line); } catch { continue; }
  if (e.type === "tool/call" && e.data?.name === "second_opinion") {
    lastArgs = { seq: e.seq, args: e.data.arguments ?? e.data.args ?? e.data.input ?? null };
  }
  if (e.type === "tool/result" && lastArgs) {
    const msg = e.data?.message ?? e.data;
    const content = Array.isArray(msg?.content) ? msg.content.map((c) => c.text ?? "").join("") : JSON.stringify(msg);
    calls.push({ seq: lastArgs.seq, args: lastArgs.args, resultHead: String(content).slice(0, 160) });
    lastArgs = null;
  }
}
console.log("\nlast second_opinion calls:");
for (const c of calls.slice(-4)) {
  console.log(`  seq=${c.seq} args=${JSON.stringify(c.args)}`);
  console.log(`    -> ${c.resultHead}`);
}

// Size of what the advisor transcript would carry: text content of surface events.
let surfaceChars = 0;
let biggest = 0;
let biggestType = "";
const types = new Map();
for (const line of lines) {
  let e;
  try { e = JSON.parse(line); } catch { continue; }
  types.set(e.type, (types.get(e.type) ?? 0) + 1);
  if (["user/message", "assistant/message", "tool/result"].includes(e.type)) {
    const n = line.length;
    surfaceChars += n;
    if (n > biggest) { biggest = n; biggestType = e.type; }
  }
}
console.log("\nsurface text volume (approx, JSON bytes):", surfaceChars);
console.log("single largest surface event:", biggestType, biggest, "bytes");
console.log("event type counts (top 8):");
for (const [t, n] of [...types].sort((a, b) => b[1] - a[1]).slice(0, 8)) console.log(`  ${String(n).padStart(6)}  ${t}`);
console.log("\nadvisor/* events persisted:", [...types].filter(([t]) => t.startsWith("advisor/")).map(([t, n]) => `${t}=${n}`).join(", ") || "none");
