// Retrospective for the host-blocked ledger: what the installed DSH packages offer for each item
// the plugin compromised on. Reads only the packages the plugin depends on (node_modules).
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const nm = (pkg) => join("node_modules", "@deepseek-ai", pkg);
const filesOf = (pkg, filter = /\.ts$/) => {
  const base = nm(pkg);
  if (!existsSync(base)) return [];
  const out = [];
  const walk = (d, depth) => {
    if (depth > 6) return;
    for (const name of readdirSync(d)) {
      if (name === "node_modules" || name.endsWith(".map")) continue;
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p, depth + 1);
      else if (filter.test(name) && st.size < 500_000 && /src/.test(p)) out.push(p);
    }
  };
  walk(base, 0);
  return out;
};
const grep = (pkg, re, max = 8, ctx = 0) => {
  const hits = [];
  for (const f of filesOf(pkg)) {
    const lines = readFileSync(f, "utf8").split("\n");
    for (let i = 0; i < lines.length && hits.length < max; i++) {
      if (re.test(lines[i])) hits.push(`${f.split("src")[1]}:${i + 1}  ${lines[i].trim().slice(0, 170)}${ctx ? "\n      " + (lines[i + ctx] ?? "").trim().slice(0, 150) : ""}`);
    }
  }
  return hits.length ? hits : ["      (no match)"];
};
const section = (title, pkg, re, max = 8) => {
  console.log(`\n## ${title}   [${pkg}  /${re.source}/]`);
  for (const h of grep(pkg, re, max)) console.log("   " + h);
};

section("startActivation options (label? instructions? delivery?)", "dsh-subagent", /^\s*(readonly )?(delivery|label|instructions|note|depth|preset|inheritsParentContext|resumeTarget|agentPreset)\??:/, 14);
section("does startActivation validate the model allowlist itself?", "dsh-subagent", /allowedRoutes|subagentModelSelection|UNAUTHORIZED|not allowed|allowlist|allow ?list/i, 6);
section("subagent/start payload (label present?)", "dsh-subagent", /interface SubagentRunInfo|interface SubagentRunEndInfo|^\s+(readonly )?(label|childSessionId|parent|reason|stopReason|failure|error|info)\??:/, 16);
section("activation.result failure diagnostics", "dsh-subagent", /interface SubagentResult|interface LocalSubagentResult|failure\??:|diagnostic|stopReason\??:/, 10);
section("spawn provider: inherit parent context / seed", "dsh-subagent-spawn-in-process", /inheritsParentContext|continuable|seed|fork/i, 8);
section("continuation lock / one-shot children", "dsh-subagent", /one-shot|cannot be continued|ARCHIVED|locked|resume\(/i, 8);
section("tool progress channel", "dsh-tools", /progress|report\(|partial|onUpdate|stream\(/i, 8);
section("sandbox policy API", "dsh-sandbox-policy", /^export (function|const|class|interface|type) \w+|^\s+(overrideOf|modeOf|setSandboxMode|effective)\w*\(/, 16);
section("session event type registry (extensible?)", "dsh-session", /KNOWN_SESSION_EVENT_TYPES|registerEventType|registerKnown|ignorable|unknown event/i, 10);
section("Session surface: snapshotEvents / readonlyView / delete", "dsh-session", /snapshotEvents|readonlyView|deriveMessages|requestHeader|delete\(|remove\(|forget\(/, 12);
