// One-off migration helper: retarget every DSH declaration at the running host line.
// Usage: node scripts/retarget-dsh.mjs <version> [range]
import { readFileSync, writeFileSync } from "node:fs";
const version = process.argv[2];
if (!version) throw new Error("usage: node scripts/retarget-dsh.mjs <version> [range]");
const RANGE = process.argv[3] ?? `>=${version} <${version.split(".")[0]}.${Number(version.split(".")[1]) + 1}.0-0`;
const file = "package.json";
const pkg = JSON.parse(readFileSync(file, "utf8"));
let changed = 0;
const bump = (group, pred, value) => {
  for (const name of Object.keys(group ?? {})) {
    if (!pred(name)) continue;
    if (group[name] !== value) { group[name] = value; changed++; }
  }
};
const isDsh = (name) => name.startsWith("@deepseek-ai/dsh-");
bump(pkg.peerDependencies, isDsh, RANGE);
bump(pkg.devDependencies, isDsh, version);
pkg.engines.dsh = RANGE;
writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
console.log("changed", changed, "declarations; engines.dsh =", RANGE);
