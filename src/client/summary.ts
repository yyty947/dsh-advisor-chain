/**
 * One-line summaries for the collapsed advisor card.
 */

/**
 * The advisor's answer without the model-facing wrapper the tool result
 * carries: the duplicate-notice line and the receipt at the top, and the
 * follow-up hint paragraph at the bottom. The card already shows the model,
 * the mode and the follow-up affordance, so those lines are noise there.
 */
const RECEIPT_HEAD = /^\s*(?:以本工具结果为准|This tool result is authoritative|\[(?:顾问|advisor)\s)/;

export function stripReceipt(text: string | undefined): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/);
  let start = 0;
  while (start < lines.length && (lines[start].trim() === "" || RECEIPT_HEAD.test(lines[start]))) start++;
  let body = lines.slice(start).join("\n");
  const cut = Math.max(body.lastIndexOf("\n\n(consult_id: "), body.lastIndexOf("\n\n(Each of the two advisors"));
  if (cut >= 0) body = body.slice(0, cut);
  return body.trim();
}

/** Strip the markdown decorations a first line commonly carries. */
function plain(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "")
    .replace(/(\*\*|__|`)/g, "")
    .trim();
}

/**
 * A short line that is a bare label ("结论", "建议") rather than a statement:
 * at most a few characters, no end punctuation, and no "label：value" yet.
 */
function isBareLabel(line: string): boolean {
  return line.length <= 6 && !/[。！？.!?]$/.test(line) && !/[：:]/.test(line);
}

/**
 * The first line of an answer that says something, for the collapsed card.
 * A bare label of an opener ("**结论**") is joined with the line after it;
 * the result is clipped to `max` characters.
 */
export function firstLineSummary(text: string | undefined, max = 120): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/).map(plain).filter((line) => line && !/^[-=*_]{3,}$/.test(line));
  if (lines.length === 0) return "";
  let summary = lines[0];
  if (isBareLabel(summary) && lines.length > 1) summary = `${summary}：${lines[1]}`;
  return summary.length > max ? `${summary.slice(0, max)}…` : summary;
}

/**
 * The first sentence of a failure reason (it may be several lines of detail).
 * C terminators end a sentence anywhere; an ASCII one only when followed by
 * whitespace or the end, so decimals and abbreviations stay whole.
 */
export function firstSentence(text: string | undefined, max = 160): string {
  if (!text) return "";
  const source = text.trim();
  let end = -1;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if ("。！？；".includes(ch) || (".!?;".includes(ch) && (i === source.length - 1 || /\s/.test(source[i + 1])))) {
      end = i;
      break;
    }
  }
  const sentence = (end === -1 ? source.split(/\r?\n/)[0] : source.slice(0, end + 1)).trim();
  return sentence.length > max ? `${sentence.slice(0, max)}…` : sentence;
}
