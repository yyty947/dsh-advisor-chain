// List upgrade-guide items for every release directory after a given one, in the running ASAR.
// Run with the Electron runtime: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/guide-delta.mjs v0.3.0-rc.2
import fs from "node:fs";
import path from "node:path";

const after = process.argv[2] ?? "v0.3.0-rc.2";
const dir = path.join(process.env.DSH_INSTALL_DIR, "docs", "upgrade-guide");
const key = (v) => {
  const [core, pre] = v.replace(/^v/, "").split("-");
  const nums = core.split(".").map(Number);
  return { nums, pre: pre ?? "" };
};
const compare = (a, b) => {
  const ka = key(a);
  const kb = key(b);
  for (let i = 0; i < 3; i++) if (ka.nums[i] !== kb.nums[i]) return ka.nums[i] - kb.nums[i];
  // a prerelease sorts before the release of the same number
  if (ka.pre && !kb.pre) return -1;
  if (!ka.pre && kb.pre) return 1;
  return ka.pre.localeCompare(kb.pre, "en", { numeric: true });
};
const all = fs.readdirSync(dir).filter((d) => d.startsWith("v")).sort(compare);
console.log("guide dirs:", all.length, "| last:", all.slice(-4).join("  "));
let total = 0;
for (const v of all) {
  if (compare(v, after) <= 0) continue;
  const d = path.join(dir, v);
  const items = fs.readdirSync(d, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name);
  console.log(`\n## ${v} (${items.length} items)`);
  total += items.length;
  for (const item of items) {
    let desc = "";
    try {
      const t = fs.readFileSync(path.join(d, item, "guide.md"), "utf8");
      const m = /^description:\s*"?(.+?)"?\s*$/m.exec(t);
      desc = m ? m[1] : "";
    } catch {
      desc = "(no guide.md)";
    }
    console.log(`  - ${item} :: ${desc.slice(0, 190)}`);
  }
}
console.log(`\ntotal items after ${after}: ${total}`);
