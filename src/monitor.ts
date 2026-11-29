import { createHash } from "node:crypto";
import type { Policy, Purpose, RobotsAnalysis } from "botlens";
import { footer, type Context } from "./context.js";
import { permissionHint, type Issue } from "./github.js";
import { analyzeRobots, changesTable, findingLines, headline, purposeTable, searchBlockedNote, type BotChange } from "./robots.js";
import { ActionError, command, getInput, setOutput, writeSummary } from "./toolkit.js";

export interface MonitorState {
  v: 1;
  url: string;
  checkedAt: string;
  found: boolean;
  sha256: string;
  policies: Record<string, Policy>;
  violations: string[];
}

/** One expected rule: a purpose or a bot, and whether it should be blocked or allowed. */
export interface Expectation {
  target: string;
  label: string;
  want: "blocked" | "allowed";
}

const PURPOSE_ALIASES: Record<string, Purpose> = {
  training: "training",
  search: "search",
  "ai-search": "search",
  user: "user",
  "user-fetch": "user",
  other: "other",
  "other-ai": "other",
};
const PURPOSE_NAME: Record<Purpose, string> = { training: "training", search: "AI search", user: "user fetch", other: "other AI" };

/** Parse `training: blocked, search: allowed, GPTBot: blocked` (commas or new lines). */
export function parseExpect(value: string, analysis: RobotsAnalysis): Expectation[] {
  const names = new Map(analysis.bots.map((b) => [b.name.toLowerCase(), b.name]));
  const out: Expectation[] = [];
  for (const raw of value.split(/[\n,;]/)) {
    const item = raw.trim();
    if (!item) continue;
    const m = /^([^:]+?)\s*:\s*(blocked|allowed)$/i.exec(item);
    if (!m) throw new ActionError(`Input "expect" must be a list like "training: blocked, search: allowed", got "${item}".`);
    const key = m[1]!.trim().toLowerCase().replace(/\s+/g, "-");
    const purpose = PURPOSE_ALIASES[key];
    const bot = names.get(m[1]!.trim().toLowerCase());
    if (!purpose && !bot) throw new ActionError(`Unknown purpose or bot "${m[1]!.trim()}" in "expect". Use training, search, user, other, or a bot name such as GPTBot.`);
    out.push({ target: purpose ?? bot!, label: purpose ? `${PURPOSE_NAME[purpose]} bots` : bot!, want: m[2]!.toLowerCase() as "blocked" | "allowed" });
  }
  return out;
}

const describeExpect = (expect: Expectation[]) => expect.map((e) => `${e.label}: ${e.want}`).join(", ");

/**
 * Ways the policy breaks `expect`. "blocked" means disallowed from the whole site;
 * "allowed" means not blocked (a few disallowed paths still count as allowed).
 */
export function violations(analysis: RobotsAnalysis, expect: Expectation[]): string[] {
  const out: string[] = [];
  for (const e of expect) {
    const bots = analysis.bots.filter((b) => b.purpose === e.target || b.name === e.target);
    const wrong = bots.filter((b) => (e.want === "blocked" ? b.policy !== "blocked" : b.policy === "blocked")).map((b) => b.name);
    if (!wrong.length) continue;
    const verb = e.want === "blocked" ? (wrong.length === 1 ? "isn't" : "aren't") : wrong.length === 1 ? "is blocked" : "are blocked";
    out.push(`Expected ${e.label} to be ${e.want}, but ${wrong.join(", ")} ${verb}.`);
  }
  return out;
}

export function robotsUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new ActionError(`Input "url" must be a site or robots.txt URL such as https://example.com, got "${input}".`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ActionError(`Input "url" must use http or https, got "${input}".`);
  if (url.pathname === "/" || url.pathname === "") url.pathname = "/robots.txt";
  return url;
}

async function fetchRobots(url: URL): Promise<string | undefined> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { "user-agent": "botlens-action (+https://github.com/ckgiri/botlens-action)" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : error instanceof Error ? error.message : String(error);
    throw new ActionError(`Couldn't fetch ${url}: ${cause}`);
  }
  if (res.status === 404 || res.status === 410) return undefined;
  if (!res.ok) throw new ActionError(`Couldn't fetch ${url}: HTTP ${res.status}. robots.txt should return 200, or 404 when there is none.`);
  return (await res.text()).replace(/\r\n/g, "\n");
}

const STATE_RE = /<!-- botlens-state:(\{.*?\}) -->/s;

export function readState(body: string | null | undefined): MonitorState | undefined {
  const m = body ? STATE_RE.exec(body) : null;
  if (!m) return undefined;
  try {
    const state = JSON.parse(m[1]!) as MonitorState;
    return state.v === 1 && state.policies ? state : undefined;
  } catch {
    return undefined;
  }
}

// "-->" can't appear inside the JSON: ">" is escaped.
const stateComment = (state: MonitorState) => `<!-- botlens-state:${JSON.stringify(state).replace(/>/g, "\\u003e")} -->`;

function changesSince(previous: MonitorState, analysis: RobotsAnalysis): BotChange[] {
  return analysis.bots
    .filter((b) => previous.policies[b.name] !== undefined && previous.policies[b.name] !== b.policy)
    .map((b) => ({ bot: b.name, operator: b.operator, purpose: b.purpose, before: previous.policies[b.name]!, after: b.policy }));
}

const utc = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
const sha = (text: string | undefined) => createHash("sha256").update(text ?? "\u0000missing").digest("hex");

export async function monitorMode(ctx: Context): Promise<number> {
  const input = getInput(ctx.env, "url");
  if (!input) throw new ActionError('mode: monitor needs "url": your site (https://example.com) or its robots.txt URL.');
  const url = robotsUrl(input);
  const text = await fetchRobots(url);
  const analysis = analyzeRobots(text);
  const expect = parseExpect(getInput(ctx.env, "expect"), analysis);
  const broken = violations(analysis, expect);
  const now = new Date().toISOString();
  const marker = `<!-- botlens-action:monitor url=${encodeURIComponent(url.href)} -->`;

  const gh = ctx.github();
  let issue: Issue | undefined;
  try {
    issue = await gh.findIssue(marker);
  } catch (error) {
    throw new ActionError(`Couldn't read the tracking issue: ${permissionHint(error, "issues: write")}`);
  }
  const previous = readState(issue?.body);
  const changes = previous ? changesSince(previous, analysis) : [];
  const edited = previous ? previous.sha256 !== sha(text) : false;
  const newViolations = broken.filter((v) => !previous?.violations.includes(v));
  const searchBlocked = changes.filter((c) => c.purpose === "search" && c.after === "blocked");
  const changed = changes.length > 0;

  const runUrl = ctx.env.GITHUB_RUN_ID && ctx.repo ? `${ctx.env.GITHUB_SERVER_URL || "https://github.com"}/${ctx.repo}/actions/runs/${ctx.env.GITHUB_RUN_ID}` : "";
  const status = !previous
    ? "🆕 **First check.** Later runs compare with this one."
    : changed
      ? `⚠️ **AI crawler access changed** since the last check (${utc(previous.checkedAt)}).`
      : edited
        ? `✏️ robots.txt was edited since the last check (${utc(previous.checkedAt)}), but no AI crawler's access changed.`
        : `✅ No change since the last check (${utc(previous.checkedAt)}).`;

  const lines = ["## 🤖 botlens: robots.txt monitor", "", `Watching **${url.href}** · checked ${utc(now)}${runUrl ? ` · [run](${runUrl})` : ""}`, "", status, ""];
  if (!text) lines.push("⚠️ No robots.txt (HTTP 404): every crawler, including AI training bots, may crawl everything.", "");
  if (changed) {
    lines.push(...headline({ before: analysis, after: analysis, changes, newlyBlockedSearch: searchBlocked }).flatMap((l) => [l, ""]));
    if (searchBlocked.length) lines.push(searchBlockedNote(searchBlocked), "");
    lines.push("### Changes since the last check", "", ...changesTable(changes), "");
  }
  if (expect.length) {
    lines.push("### Expected policy", "", `\`${describeExpect(expect)}\``, "", ...(broken.length ? broken.map((v) => `- ❌ ${v}`) : ["- ✅ robots.txt matches the expected policy."]), "");
  }
  lines.push("### Policy by purpose", "", ...purposeTable(analysis), "", "### botlens findings", "", ...findingLines(analysis.findings), "", footer());
  const markdown = lines.join("\n");

  writeSummary(ctx.io, markdown);
  setOutput(ctx.io, "changed", String(changed));
  setOutput(ctx.io, "violation", String(broken.length > 0));
  setOutput(ctx.io, "search-blocked", String(searchBlocked.length > 0));
  setOutput(ctx.io, "report", markdown);
  ctx.io.log(`${url.href}: ${!previous ? "first check" : changed ? `${changes.length} AI crawler(s) changed` : edited ? "edited, no AI crawler changed" : "no change"}; ${broken.length} expectation(s) broken.`);

  const state: MonitorState = { v: 1, url: url.href, checkedAt: now, found: text !== undefined, sha256: sha(text), policies: Object.fromEntries(analysis.bots.map((b) => [b.name, b.policy])), violations: broken };
  const body = `${marker}\n${markdown}\n\n${stateComment(state)}`;
  const alert = changed || newViolations.length > 0;
  try {
    if (!issue) {
      issue = await gh.createIssue(getInput(ctx.env, "issue-title") || "botlens: robots.txt monitor", body);
      ctx.io.log(`Created tracking issue #${issue.number}${issue.html_url ? `: ${issue.html_url}` : ""}`);
    } else if (edited || alert || broken.join() !== previous?.violations.join() || !previous) {
      await gh.updateIssue(issue.number, { body, ...(alert && issue.state === "closed" ? { state: "open" as const } : {}) });
      ctx.io.log(`Updated tracking issue #${issue.number}`);
      if (alert) {
        const note = [
          `### ⚠️ ${changed ? "AI crawler access changed" : "robots.txt breaks the expected policy"}: ${url.href}`,
          "",
          ...(changed ? [...headline({ before: analysis, after: analysis, changes, newlyBlockedSearch: searchBlocked }).flatMap((l) => [l, ""]), ...changesTable(changes), ""] : []),
          ...(searchBlocked.length ? [searchBlockedNote(searchBlocked), ""] : []),
          ...newViolations.map((v) => `- ❌ ${v}`),
          ...(runUrl ? ["", `[Workflow run](${runUrl})`] : []),
        ].join("\n");
        await gh.comment(issue.number, note);
        ctx.io.log(`Commented on #${issue.number}`);
      }
    } else {
      ctx.io.log(`Tracking issue #${issue.number} is up to date.`);
    }
    setOutput(ctx.io, "issue-number", String(issue.number));
  } catch (error) {
    command(ctx.io, "error", `Couldn't update the tracking issue: ${permissionHint(error, "issues: write")}`);
    return 1;
  }

  const reasons: string[] = [];
  if (ctx.failOn.has("change") && changed) reasons.push(`access changed for ${changes.length} AI crawler(s)`);
  if (ctx.failOn.has("violation") && broken.length) reasons.push(broken.join(" "));
  if (reasons.length) {
    command(ctx.io, "error", `robots.txt monitor failed (fail-on: ${[...ctx.failOn].join(", ")}): ${reasons.join("; ")}`);
    return 1;
  }
  return 0;
}
