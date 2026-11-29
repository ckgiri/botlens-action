import { join, relative } from "node:path";
import { analyze, formatReport, type Report } from "botlens";
import { footer, type Context } from "./context.js";
import { globFiles } from "./glob.js";
import { permissionHint } from "./github.js";
import { ActionError, command, getBoolean, getInput, setOutput, splitList, writeSummary } from "./toolkit.js";

export const REPORT_MARKER = "<!-- botlens-action:report -->";

/** botlens's --since rule, checked here so a bad value fails before any work starts. */
export function parseSince(value: string, now: number): number {
  const rel = /^(\d+)([dhm])$/.exec(value.trim());
  if (rel) return now - Number(rel[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000 }[rel[2] as "d" | "h" | "m"];
  const date = Date.parse(value);
  if (Number.isNaN(date)) throw new ActionError(`Input "since" must look like 7d, 24h or a date (2026-11-01), got "${value}".`);
  return date;
}

/** Key numbers, for the `stats` output and the single-number outputs. */
export function stats(report: Report) {
  return {
    files: report.files.length,
    lines: report.lines,
    requests: report.requests,
    aiRequests: report.ai.requests,
    aiBytes: report.ai.bytes,
    aiVisits: report.referrals.reduce((n, r) => n + r.visits, 0),
    fakeRequests: report.bots.reduce((n, b) => n + b.verification.spoofed, 0),
    bots: Object.fromEntries(report.bots.map((b) => [b.name, b.requests])),
    visitsFrom: Object.fromEntries(report.referrals.map((r) => [r.product, r.visits])),
    warnings: report.findings.filter((f) => f.level === "warning").length,
    from: report.from === undefined ? null : new Date(report.from).toISOString(),
    to: report.to === undefined ? null : new Date(report.to).toISOString(),
  };
}

export async function reportMode(ctx: Context): Promise<number> {
  const patterns = splitList(getInput(ctx.env, "logs"));
  if (!patterns.length) throw new ActionError('mode: report needs "logs": log file paths or globs, such as logs/access.log*. Download them in an earlier step.');
  const files = [...new Set(patterns.flatMap((p) => globFiles(p, ctx.workspace)))];
  if (!files.length) throw new ActionError(`No log files match ${patterns.map((p) => `"${p}"`).join(", ")} (looked in ${ctx.workspace}). Download the logs in an earlier step.`);

  const since = getInput(ctx.env, "since");
  const sinceMs = since ? parseSince(since, Date.now()) : undefined;
  const compare = getInput(ctx.env, "compare");
  let compareDays: number | undefined;
  if (compare) {
    const m = /^(\d+)d?$/.exec(compare);
    compareDays = m ? Number(m[1]) : NaN;
    if (!(Number.isInteger(compareDays) && compareDays > 0)) throw new ActionError(`Input "compare" must be a number of days like 7d or 30d, got "${compare}".`);
  }
  const robotsUrl = getInput(ctx.env, "robots-url");
  if (robotsUrl && !/^https?:\/\//i.test(robotsUrl)) throw new ActionError(`Input "robots-url" must start with http:// or https://, got "${robotsUrl}".`);
  const verify = getBoolean(ctx.env, "verify", false);
  const issue = getBoolean(ctx.env, "issue", false);

  const shown = files.map((f) => relative(ctx.workspace, f).replace(/\\/g, "/") || f);
  ctx.io.log(`Reading ${files.length} log file(s): ${shown.join(", ")}${verify ? " (verifying bots)" : ""}`);
  const report = await analyze({
    files,
    since: sinceMs,
    compareDays,
    robots: robotsUrl || undefined,
    verify,
    // Cache the operators' IP lists in the runner's temp folder.
    ...(ctx.env.RUNNER_TEMP ? { cacheDir: join(ctx.env.RUNNER_TEMP, "botlens-cache") } : {}),
  });
  // Paths relative to the workspace, so runner paths don't end up in issues.
  report.files = shown;

  const markdown = [formatReport(report, "markdown"), "", footer(`${shown.length} log file${shown.length === 1 ? "" : "s"}${verify ? " · bots verified" : ""}`)].join("\n");
  const numbers = stats(report);
  writeSummary(ctx.io, markdown);
  setOutput(ctx.io, "report", markdown);
  setOutput(ctx.io, "requests", String(numbers.requests));
  setOutput(ctx.io, "ai-requests", String(numbers.aiRequests));
  setOutput(ctx.io, "ai-visits", String(numbers.aiVisits));
  setOutput(ctx.io, "fake-requests", String(numbers.fakeRequests));
  setOutput(ctx.io, "stats", JSON.stringify(numbers));
  ctx.io.log(`AI crawlers: ${numbers.aiRequests} of ${numbers.requests} requests. Visits from AI products: ${numbers.aiVisits}. ${report.findings.length} finding(s).`);

  if (issue) {
    const title = getInput(ctx.env, "issue-title") || "botlens: AI crawler report";
    const body = `${REPORT_MARKER}\n${markdown}`;
    try {
      const gh = ctx.github();
      const existing = await gh.findIssue(REPORT_MARKER);
      const result = existing ? await gh.updateIssue(existing.number, { title, body }) : await gh.createIssue(title, body);
      ctx.io.log(`${existing ? "Updated" : "Created"} issue #${result.number}${result.html_url ? `: ${result.html_url}` : ""}`);
      setOutput(ctx.io, "issue-number", String(result.number));
    } catch (error) {
      command(ctx.io, "error", `Couldn't create or update the report issue: ${permissionHint(error, "issues: write")}`);
      return 1;
    }
  }
  return 0;
}
