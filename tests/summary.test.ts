import { describe, expect, it } from "vitest";
import { firstLineSummary, firstSentence, stripReceipt } from "../src/client/summary";

describe("stripReceipt", () => {
  it("removes the model-facing wrapper: notice line, receipt, and the follow-up hint at the bottom", () => {
    const text = [
      "以本工具结果为准：宿主随后可能在对话里投递一条内容相同的顾问完成通知，那是重复投递，忽略即可。",
      "[顾问 z-ai/glm-5.4 · 盲审 · 抄本 0 条]",
      "**不要合并**。",
      "",
      "风险在第三段。",
      "",
      "(consult_id: 86697236-149f-44ae-83aa-2d4d4d9a46b2 —— 如需继续追问该顾问，携带此 consult_id 与 follow_up 参数再次调用。追问结果以本次工具返回为准；宿主随后可能在对话里投递一条内容相同的子代理完成通知，忽略即可。)",
    ].join("\n");
    expect(stripReceipt(text)).toBe("**不要合并**。\n\n风险在第三段。");
    expect(stripReceipt("This tool result is authoritative: duplicate notice.\n[advisor m · standalone · transcript 0 entries]\nKeep it.\n\n(Each of the two advisors can be followed up separately: a; b. More.)")).toBe("Keep it.");
  });

  it("leaves an answer that carries no wrapper untouched", () => {
    expect(stripReceipt("plain answer\nsecond line")).toBe("plain answer\nsecond line");
    expect(stripReceipt("")).toBe("");
    expect(stripReceipt(undefined)).toBe("");
  });
});

describe("firstLineSummary", () => {
  it("takes the first line that says something, ignoring decorations, rules and blank lines", () => {
    expect(firstLineSummary("\n---\n\n## 结论：可用\n\n细节…")).toBe("结论：可用");
    expect(firstLineSummary("- **建议采用方案 A**，因为…\n第二行")).toBe("建议采用方案 A，因为…");
    expect(firstLineSummary("1. 先修测试\n再改实现")).toBe("先修测试：再改实现"); // a short opener is joined with the next line
    expect(firstLineSummary("   ")).toBe("");
    expect(firstLineSummary(undefined)).toBe("");
  });

  it("clips long answers and keeps the clip marker inside the budget", () => {
    const s = firstLineSummary("x".repeat(400));
    expect(s.length).toBe(121);
    expect(s.endsWith("…")).toBe(true);
    expect(firstLineSummary("y".repeat(60), 40).length).toBe(41);
  });

  it("gives an advisor answer that opens with a bold verdict a readable summary", () => {
    // A complete short sentence stands on its own; a bare label takes the next line.
    expect(firstLineSummary("**不要合并**。\n\n风险在…")).toBe("不要合并。");
    expect(firstLineSummary("**结论**\n建议采用方案 A")).toBe("结论：建议采用方案 A");
    expect(firstLineSummary("耗时 1.5 秒\n其余略")).toBe("耗时 1.5 秒");
  });
});

describe("firstSentence", () => {
  it("keeps only the first sentence of a failure reason, in either language", () => {
    expect(firstSentence("鉴权失败：bad key。请检查设置")).toBe("鉴权失败：bad key。");
    expect(firstSentence("Timed out: silent for 300 s. Retry with a larger window")).toBe("Timed out: silent for 300 s.");
    // An ASCII period inside a number is not a sentence end.
    expect(firstSentence("Timed out after 1.5 s. Retry")).toBe("Timed out after 1.5 s.");
    expect(firstSentence("第一行\n第二行")).toBe("第一行");
    expect(firstSentence("")).toBe("");
    expect(firstSentence("z".repeat(300), 50).length).toBe(51);
  });
});
