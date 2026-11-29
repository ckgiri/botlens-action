import { analyzeRobots, BOTS, PURPOSE_LABEL, type Finding, type Policy, type Purpose, type PurposePolicy, type RobotsAnalysis } from "botlens";

export const PURPOSES: Purpose[] = ["training", "search", "user", "other"];

export interface BotChange {
  bot: string;
  operator: string;
  purpose: Purpose;
  before: Policy;
  after: Policy;
}

export interface RobotsDiff {
  before: RobotsAnalysis;
  after: RobotsAnalysis;
  changes: BotChange[];
  /** AI search bots that were reachable before and are fully blocked now. */
  newlyBlockedSearch: BotChange[];
}

export { analyzeRobots };

export function diffRobots(beforeText: string | undefined, afterText: string | undefined): RobotsDiff {
  return diffAnalyses(analyzeRobots(beforeText), analyzeRobots(afterText));
}

export function diffAnalyses(before: RobotsAnalysis, after: RobotsAnalysis): RobotsDiff {
  const old = new Map(before.bots.map((b) => [b.name, b.policy]));
  const changes = after.bots
    .filter((b) => old.has(b.name) && old.get(b.name) !== b.policy)
    .map((b) => ({ bot: b.name, operator: b.operator, purpose: b.purpose, before: old.get(b.name)!, after: b.policy }));
  return { before, after, changes, newlyBlockedSearch: changes.filter((c) => c.purpose === "search" && c.after === "blocked") };
}

const ICON: Record<PurposePolicy, string> = { allowed: "✅ allowed", partial: "🟡 partial", blocked: "🚫 blocked", mixed: "🟡 mixed" };
export const policyCell = (p: PurposePolicy) => ICON[p];

const PURPOSE_TITLE: Record<Purpose, string> = { training: "Training", search: "AI search", user: "User fetch", other: "Other AI" };
const PURPOSE_HINT: Record<Purpose, string> = {
  training: "collect data to train models",
  search: "cite your pages in AI answers and send visitors",
  user: "fetch a page when someone asks an assistant",
  other: "other AI uses",
};

/** Before/after table per purpose. Pass `before` undefined for a single-state table. */
export function purposeTable(after: RobotsAnalysis, before?: RobotsAnalysis): string[] {
  if (!before) {
    return ["| Purpose | Policy | What these bots do |", "|---|---|---|", ...PURPOSES.map((p) => `| ${PURPOSE_TITLE[p]} | ${policyCell(after.purposes[p])} | ${PURPOSE_HINT[p]} |`)];
  }
  return [
    "| Purpose | Before | After |",
    "|---|---|---|",
    ...PURPOSES.map((p) => {
      const b = before.purposes[p];
      const a = after.purposes[p];
      return `| ${PURPOSE_TITLE[p]} | ${policyCell(b)} | ${a === b ? policyCell(a) : `**${policyCell(a)}**`} |`;
    }),
  ];
}

export function changesTable(changes: BotChange[]): string[] {
  return [
    "| Bot | Operator | Purpose | Before | After |",
    "|---|---|---|---|---|",
    ...changes.map((c) => `| ${c.bot} | ${c.operator} | ${PURPOSE_LABEL[c.purpose]} | ${policyCell(c.before)} | ${policyCell(c.after)} |`),
  ];
}

export const findingLines = (findings: Finding[]) => (findings.length ? findings.map((f) => `- ${f.level === "warning" ? "⚠️ " : ""}${f.message}`) : ["- ✅ No problems found in the AI crawler policy."]);

const list = (names: string[]) => (names.length <= 6 ? names.join(", ") : `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`);

/** Short lines: which bots gain or lose access. */
export function headline(diff: RobotsDiff): string[] {
  const out: string[] = [];
  const by = (pred: (c: BotChange) => boolean) => diff.changes.filter(pred).map((c) => c.bot);
  const blocked = by((c) => c.after === "blocked");
  const opened = by((c) => c.before === "blocked" && c.after !== "blocked");
  const lifted = by((c) => c.before === "partial" && c.after === "allowed");
  const partial = by((c) => c.before === "allowed" && c.after === "partial");
  if (blocked.length) out.push(`🚫 **Newly blocked:** ${list(blocked)}`);
  if (opened.length) out.push(`✅ **Newly allowed:** ${list(opened)}`);
  if (partial.length) out.push(`🟡 **Now partly restricted:** ${list(partial)}`);
  if (lifted.length) out.push(`🟢 **Fewer restrictions:** ${list(lifted)}`);
  return out;
}

/** A GitHub alert explaining why blocking AI search bots costs visitors. */
export function searchBlockedNote(blocked: BotChange[]): string {
  const names = [...new Set(blocked.map((c) => c.bot))];
  const described = names.map((name) => {
    const note = BOTS.find((b) => b.name === name)?.note;
    return `**${name}**${note ? ` (${note})` : ""}`;
  });
  const operators = [...new Set(blocked.map((c) => c.operator))];
  return [
    "> [!WARNING]",
    `> **AI search crawlers send you visitors. This blocks ${names.length === 1 ? "one of them" : names.length === 2 ? "two of them" : `${names.length} of them`}:** ${described.join(", ")}.`,
    `> AI answers from ${operators.join(" and ")} won't be able to cite or link your pages.`,
    "> To stop AI training only, block the training crawlers (GPTBot, ClaudeBot, CCBot, Google-Extended…) and leave the search ones allowed.",
  ].join("\n");
}
