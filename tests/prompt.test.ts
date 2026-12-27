import { describe, expect, it } from "vitest";
import { buildSectionText, describeConfigChange, modelRelevantSignature } from "../src/prompt";
import { normalizeConfig } from "../src/config";

const base = {
  enabled: true,
  mode: "auto" as const,
  contextMode: "inherited" as const,
  advisorPrompt: "custom prompt",
  advisorComposition: "lean" as const,
  presetRole: false,
  chain: [{ provider: "p", model: "m" }],
  followup: { maxRounds: 8, maxTurns: 10 },
  legacyNoticeDismissed: false,
  trigger: { repeatThreshold: 3 },
  limits: { defaultTimeoutMs: 300000, transcriptMaxChars: 120000, perEntryMaxChars: 4000 },
};

describe("buildSectionText", () => {
  it("returns empty when disabled or chain empty", () => {
    expect(buildSectionText({ ...base, enabled: false }, undefined, 3)).toBe("");
    expect(buildSectionText({ ...base, chain: [] }, undefined, 3)).toBe("");
  });

  it("manual mode is a short paragraph without auto guidance", () => {
    const text = buildSectionText({ ...base, mode: "manual" }, undefined, 3);
    expect(text).toContain("手动模式");
    expect(text).not.toContain("调用判据");
  });

  it("auto mode contains DSH-adapted guidance and no codex-era protocol", () => {
    const text = buildSectionText(base, undefined, 3);
    expect(text).toContain("second_opinion");
    expect(text).toContain("不要复述对话已有的内容");
    // merged codex refinements
    expect(text).toContain("调用判据");
    expect(text).toContain("不要机械调用");
    expect(text).toContain("合并为一次咨询");
    expect(text).toContain("先自己查证");
    // codex-advisor protocol artifacts must not appear
    expect(text).not.toContain("ask_advisors");
    expect(text).not.toContain("CODEX_ADVISOR");
    expect(text).not.toContain("模型优先级");
    expect(text).not.toContain("spawn_agent");
  });

  it("escalates at the repeat threshold and reminds below it", () => {
    const high = buildSectionText(base, { count: 3, text: "q" }, 3);
    expect(high).toContain("强制咨询");
    const low = buildSectionText(base, { count: 2, text: "q" }, 3);
    expect(low).toContain("提醒");
    expect(low).not.toContain("强制咨询");
    expect(buildSectionText(base, { count: 1, text: "q" }, 3)).not.toContain("提醒");
  });
});

describe("normalizeConfig", () => {
  it("fills schema defaults for missing fields", () => {
    const cfg = normalizeConfig({});
    expect(cfg.enabled).toBe(true);
    expect(cfg.mode).toBe("auto");
    expect(cfg.chain).toEqual([]);
    expect(cfg.trigger.repeatThreshold).toBe(3);
    expect(cfg.limits.transcriptMaxChars).toBe(120000);
  });

  it("drops invalid chain entries and keeps valid ones", () => {
    const cfg = normalizeConfig({
      chain: [
        { provider: "p1", model: "m1" },
        { provider: "", model: "m2" },
        { provider: "p3" },
        { model: "m4" },
        null,
      ],
    });
    expect(cfg.chain).toEqual([{ label: undefined, provider: "p1", model: "m1" }]);
  });

  it("unwraps schemastery volatile observables", () => {
    const volatile = { get: () => "manual" };
    const cfg = normalizeConfig({ mode: volatile, chain: [{ provider: "p", model: "m" }] });
    expect(cfg.mode).toBe("manual");
    expect(cfg.chain[0].provider).toBe("p");
  });

  it("drops the persisted model catalog written by earlier releases", () => {
    const cfg = normalizeConfig({ modelCatalog: { "z-ai": ["glm-5.3-flash"] } });
    expect("modelCatalog" in cfg).toBe(false);
  });
});

describe("setting changes the model must see", () => {
  it("describes only model-relevant changes, newest values last", () => {
    const before = normalizeConfig({ chain: [{ provider: "a", model: "1" }], followup: { maxRounds: 8, maxTurns: 10 } });
    const after = normalizeConfig({ mode: "manual", contextMode: "standalone", chain: [{ provider: "a", model: "1" }, { provider: "b", model: "2" }], followup: { maxRounds: 4, maxTurns: 0 }, limits: { transcriptMaxChars: 1 } });
    const note = describeConfigChange(before, after, "zh")!;
    expect(note).toContain("触发模式 auto→manual");
    expect(note).toContain("默认咨询模式 继承→盲审");
    expect(note).toContain("追问上限 8→4");
    expect(note).toContain("顾问归档轮数 10→不归档");
    // The two chains are set apart: the arrow between entries must not read as one long chain.
    expect(note).toContain("顾问链由「a/1」变为「a/1 → b/2」");
    expect(note).not.toContain("a/1→a/1");
    // Budgets and timeouts are invisible to the model and never announced.
    expect(note).not.toContain("抄本");
    expect(modelRelevantSignature(before)).not.toBe(modelRelevantSignature(after));
    expect(describeConfigChange(after, { ...after, advisorPrompt: "x", limits: { ...after.limits, defaultTimeoutMs: 5 } }, "zh")).toBeUndefined();
  });

  it("the section carries the latest change notes after the rules", () => {
    const text = buildSectionText(base, undefined, 3, "zh", ["追问上限 8→4"]);
    expect(text).toContain("【设置已变更】追问上限 8→4");
    expect(text.indexOf("【设置已变更】")).toBeGreaterThan(text.indexOf("5. 追问的结果"));
    // Only the newest three notes are kept.
    const many = buildSectionText(base, undefined, 3, "zh", ["a", "b", "c", "d"]);
    expect(many).not.toContain("【设置已变更】a（");
    expect(many.match(/【设置已变更】/g)?.length).toBe(3);
  });
});

describe("advisor-opinion handling rule", () => {
  it("spells out the three tiers: silent absorption, self-adjudication with a one-line trace, escalation criteria in plain words", () => {
    const zh = buildSectionText(base, undefined, 3, "zh");
    expect(zh).toContain("直接融入方案，不必专门说明");
    expect(zh).toContain("先自己查证");
    expect(zh).toContain("用一句话写明分歧点");
    expect(zh).toContain("取决于用户的偏好或优先级");
    expect(zh).toContain("避开术语");
    expect(zh).toContain("ask_user_question");
    const en = buildSectionText(base, undefined, 3, "en");
    expect(en).toContain("fold it into the plan silently");
    expect(en).toContain("overrule the advisor");
    expect(en).toContain("expensive and irreversible");
  });
});