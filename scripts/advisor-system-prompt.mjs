// Print the advisor child's system-prompt block sizes from a DSH session log.
import fs from "node:fs";
import zlib from "node:zlib";
const t = zlib.zstdDecompressSync(fs.readFileSync(process.argv[2])).toString("utf8");
const events = t.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const e = events.find((x) => x.type === "system/message");
if (!e) { console.log("no system/message"); process.exit(0); }
const blocks = e.data.message.content;
let total = 0;
for (const b of blocks) {
  const s = (b.text ?? "").trim();
  total += s.length;
  console.log(String(s.length).padStart(6), s.slice(0, 72).replace(/\s+/g, " "));
}
console.log("blocks", blocks.length, "| total chars", total);
