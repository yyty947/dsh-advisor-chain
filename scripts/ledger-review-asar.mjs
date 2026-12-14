// Retrospective for the host-blocked ledger: host-only packages in the running ASAR.
// Run with the Electron runtime (ELECTRON_RUN_AS_NODE=1) so the ASAR is readable.
import fs from "node:fs";
import path from "node:path";

const scope = path.join(process.env.DSH_INSTALL_DIR, "..");
const filesOf = (pkg) => {
  const base = path.join(scope, pkg);
  const out = [];
  if (!fs.existsSync(base)) return out;
  const walk = (d, depth) => {
    if (depth > 6) return;
    for (const n of fs.readdirSync(d)) {
      if (n === "node_modules" || n.endsWith(".map")) continue;
      const p = path.join(d, n);
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (/\.(ts|md)$/.test(n) && st.size < 500_000 && /src|README/.test(p)) out.push(p);
    }
  };
  walk(base, 0);
  return out;
};
const grep = (pkg, re, max = 8) => {
  const hits = [];
  const files = filesOf(pkg);
  if (files.length === 0) return [`(package not found: ${pkg})`];
  for (const f of files) {
    const lines = fs.readFileSync(f, "utf8").split("\n");
    for (let i = 0; i < lines.length && hits.length < max; i++) {
      if (re.test(lines[i])) hits.push(`${path.relative(path.join(scope, pkg), f)}:${i + 1}  ${lines[i].trim().slice(0, 165)}`);
    }
  }
  return hits.length ? hits : ["(no match)"];
};
const section = (title, pkgs, re, max = 8) => {
  console.log(`\n## ${title}   [${pkgs.join(", ")}  /${re.source}/]`);
  let n = 0;
  for (const pkg of pkgs) {
    for (const h of grep(pkg, re, max)) {
      if (n++ < max) console.log(`   ${pkg} ${h}`);
    }
  }
};

section("session delete / archive API", ["dsh-session-data", "dsh-session-store", "dsh-workspace", "dsh-session-reference", "dsh-api-workspace-controller"], /\b(delete|remove|archive|unarchive|forget)\w*Session\w*\s*\(|archiveSession|archivedSessionIds|^export (function|const) (archive|delete|remove)\w*/i, 14);
section("host-side locale / i18n service", ["dsh-locale", "dsh-host-locale", "dsh-i18n", "dsh-client-locale", "dsh-settings"], /provide\(['"]locale|class \w*Locale\w*Service|ctx\.locale\b|register\(ns|host locale/i, 8);
section("can a plugin declare a Remote namespace?", ["dsh-api-remotes", "dsh-api-remote-access"], /third[- ]party|plugin|declare|extend|custom namespace|registerRemote|RemoteDefinition/i, 10);
section("spawn provider options", ["dsh-subagent-spawn-in-process", "dsh-subagent"], /inheritsParentContext|readonly continuable|prepareContinuable|class \w*Provider/, 10);
section("subagent/start payload fields", ["dsh-subagent"], /export interface SubagentRunInfo|export interface SubagentRunEndInfo|export interface SubagentStartSpec|export interface StartActivation\w*/, 8);
section("delegation note text (answer the human user)", ["dsh-subagent", "dsh-agent"], /answer the human user|delegat(e|ion) note|You are a (?:delegated|subagent)|You can still message other agents/i, 8);
section("CUA preset config keys", ["dsh-cua"], /agentPreset\??:|z\.object\(\{|enabled\??:|standaloneRunCode\??:/, 8);
