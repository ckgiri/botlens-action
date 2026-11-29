import { execFileSync } from "node:child_process";
import { footer, type Context } from "./context.js";
import { permissionHint } from "./github.js";
import { changesTable, diffRobots, findingLines, headline, purposeTable, searchBlockedNote, type RobotsDiff } from "./robots.js";
import { ActionError, command, getBoolean, getInput, setOutput, splitList, writeSummary } from "./toolkit.js";

export const GUARD_MARKER = "<!-- botlens-action:robots-guard -->";

/** Where sites usually keep a static robots.txt. */
export const STATIC_PATHS = ["robots.txt", "public/robots.txt", "static/robots.txt", "src/robots.txt", "app/robots.txt"];
/** Next.js App Router files that build robots.txt at runtime. */
export const DYNAMIC_PATHS = ["app/robots.ts", "app/robots.js", "src/app/robots.ts", "src/app/robots.js"];

const isDynamic = (path: string) => !/\.txt$/i.test(path);
const normalize = (path: string) => path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
const lf = (text: string | undefined) => (text === undefined ? undefined : text.replace(/\r\n/g, "\n"));
const short = (sha: string) => sha.slice(0, 7);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

function tryGit(cwd: string, args: string[]): string | undefined {
  try {
    return git(cwd, args);
  } catch {
    return undefined;
  }
}

const hasCommit = (cwd: string, sha: string) => tryGit(cwd, ["cat-file", "-e", `${sha}^{commit}`]) !== undefined;

/** Make sure the base commit is there, fetching just that commit when the checkout is shallow. */
function ensureCommit(ctx: Context, sha: string): void {
  if (hasCommit(ctx.workspace, sha)) return;
  ctx.io.log(`Base commit ${short(sha)} isn't in the checkout. Fetching it…`);
  tryGit(ctx.workspace, ["fetch", "--no-tags", "--depth=1", "origin", sha]);
  if (!hasCommit(ctx.workspace, sha)) {
    throw new ActionError(`Couldn't read the base commit ${short(sha)}. Use actions/checkout with "fetch-depth: 0" before botlens-action.`);
  }
}

/** Blob id of each of `paths` that exists at `rev`, in one git call. Same id means same content. */
function blobs(cwd: string, rev: string, paths: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of git(cwd, ["ls-tree", "-r", "-z", rev, "--", ...paths]).split("\0")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(entry);
    if (m) out.set(m[2]!, m[1]!);
  }
  return out;
}

/** File content at a commit, or undefined when it doesn't exist there. */
const showFile = (cwd: string, rev: string, path: string) => lf(tryGit(cwd, ["show", `${rev}:${path}`]));

interface FileResult {
  path: string;
  status: "added" | "deleted" | "modified";
  dynamic: boolean;
  diff?: RobotsDiff;
}

function renderFile(file: FileResult): string[] {
  const label = file.dynamic ? "generated at runtime" : file.status === "added" ? "new file" : file.status;
  const out = [`### \`${file.path}\` (${label})`, ""];
  if (file.dynamic) {
    out.push(
      "This file builds robots.txt when the site runs, so its rules can't be checked from the code.",
      "",
      "Check the deployed robots.txt instead: run botlens-action with `mode: monitor` and `url: https://your-site.com` on a schedule or after each deploy.",
      "",
    );
    return out;
  }
  const diff = file.diff!;
  if (file.status === "deleted") out.push("robots.txt is removed: every crawler, including AI training bots, may crawl everything.", "");
  if (file.status === "added") out.push("A new robots.txt. Before it, every crawler could crawl everything.", "");
  const lines = headline(diff);
  out.push(...(lines.length ? lines.flatMap((l) => [l, ""]) : ["No AI crawler's access changes.", ""]));
  out.push(...purposeTable(diff.after, diff.before), "");
  if (diff.changes.length) {
    out.push(diff.changes.length <= 12 ? "<details open>" : "<details>", `<summary><b>${plural(diff.changes.length, "AI crawler")} changed</b></summary>`, "", ...changesTable(diff.changes), "", "</details>", "");
  }
  if (file.status !== "deleted") out.push("#### botlens findings for the new robots.txt", "", ...findingLines(diff.after.findings), "");
  return out;
}

export async function robotsGuard(ctx: Context): Promise<number> {
  const pr = ctx.event.pull_request as { number?: number; base?: { sha?: string }; head?: { sha?: string } } | undefined;
  if (!pr?.base?.sha || !pr.number) {
    throw new ActionError(`mode: robots-guard runs on pull requests, but this is a "${ctx.eventName || "unknown"}" event. Trigger it with "on: pull_request", or use mode: monitor or report.`);
  }
  if (tryGit(ctx.workspace, ["rev-parse", "--is-inside-work-tree"])?.trim() !== "true") {
    throw new ActionError(`No git checkout in ${ctx.workspace}. Add "uses: actions/checkout@v5" with "fetch-depth: 0" before botlens-action.`);
  }
  const baseSha = pr.base.sha;
  ensureCommit(ctx, baseSha);
  // On pull_request, actions/checkout checks out the merge commit: the result of merging the PR into its base.
  const headSha = tryGit(ctx.workspace, ["rev-parse", "HEAD"])?.trim() ?? "HEAD";

  const explicit = splitList(getInput(ctx.env, "path")).map(normalize);
  const paths = explicit.length ? explicit : [...STATIC_PATHS, ...DYNAMIC_PATHS];
  const baseBlobs = blobs(ctx.workspace, baseSha, paths);
  const headBlobs = blobs(ctx.workspace, headSha, paths);
  const files: FileResult[] = [];
  const seen: string[] = [];
  for (const path of paths) {
    if (!baseBlobs.has(path) && !headBlobs.has(path)) {
      if (explicit.length) command(ctx.io, "warning", `${path} isn't in the base branch or the pull request.`);
      continue;
    }
    seen.push(path);
    if (baseBlobs.get(path) === headBlobs.get(path)) continue;
    const before = baseBlobs.has(path) ? showFile(ctx.workspace, baseSha, path) : undefined;
    const after = headBlobs.has(path) ? showFile(ctx.workspace, headSha, path) : undefined;
    if (before === after) continue;
    const status = before === undefined ? "added" : after === undefined ? "deleted" : "modified";
    const dynamic = isDynamic(path);
    files.push({ path, status, dynamic, diff: dynamic ? undefined : diffRobots(before, after) });
  }

  const statics = files.filter((f) => !f.dynamic);
  const changes = statics.flatMap((f) => f.diff!.changes);
  const searchBlocked = [...new Set(statics.flatMap((f) => f.diff!.newlyBlockedSearch.map((c) => c.bot)))];
  const changedBots = new Set(changes.map((c) => c.bot)).size;
  const changed = changedBots > 0;

  let markdown: string;
  if (!files.length) {
    const checked = seen.length ? seen.map((p) => `\`${p}\``).join(", ") : "no robots.txt in the usual places";
    markdown = ["## 🤖 botlens: robots.txt check", "", `✅ This pull request doesn't change robots.txt (checked: ${checked}).`, "", footer()].join("\n");
  } else {
    const verdict = searchBlocked.length
      ? `❌ **This pull request blocks AI search crawlers that send you visitors.** It changes access for ${plural(changedBots, "AI crawler")}.`
      : changed
        ? `🔄 **This pull request changes what ${plural(changedBots, "AI crawler")} can access.**`
        : statics.length
          ? "✅ **robots.txt is edited, but no AI crawler's access changes.**"
          : "🔍 **This pull request changes how robots.txt is generated.** botlens can't check it from the code.";
    const lines = [GUARD_MARKER, "## 🤖 botlens: robots.txt check", "", verdict, ""];
    if (searchBlocked.length) lines.push(searchBlockedNote(statics.flatMap((f) => f.diff!.newlyBlockedSearch)), "");
    markdown = [...lines, ...files.flatMap(renderFile), footer(`${short(baseSha)} → ${short(headSha)}`)].join("\n");
  }

  ctx.io.log(files.length ? `robots.txt changes: ${files.map((f) => `${f.path} (${f.status})`).join(", ")}. ${plural(changedBots, "AI crawler")} changed.` : "No robots.txt changes in this pull request.");
  writeSummary(ctx.io, markdown);
  setOutput(ctx.io, "changed", String(changed));
  setOutput(ctx.io, "search-blocked", String(searchBlocked.length > 0));
  setOutput(ctx.io, "report", markdown);

  if (getBoolean(ctx.env, "comment", true)) {
    try {
      const gh = ctx.github();
      if (files.length) {
        const { comment, created } = await gh.upsertComment(pr.number, GUARD_MARKER, markdown);
        ctx.io.log(`${created ? "Posted" : "Updated"} the PR comment${comment.html_url ? `: ${comment.html_url}` : ""}`);
      } else {
        // An earlier run commented, but the change was reverted: replace the stale advice.
        const existing = await gh.findComment(pr.number, GUARD_MARKER);
        if (existing) {
          await gh.request("PATCH", `/repos/${gh.repo}/issues/comments/${existing.id}`, { body: `${GUARD_MARKER}\n${markdown}` });
          ctx.io.log("Updated the earlier PR comment: robots.txt is no longer changed.");
        }
      }
    } catch (error) {
      command(ctx.io, "warning", `Couldn't post the PR comment: ${permissionHint(error, "pull-requests: write")}`);
    }
  }

  const reasons: string[] = [];
  if (ctx.failOn.has("search-blocked") && searchBlocked.length) reasons.push(`it blocks AI search crawlers: ${searchBlocked.join(", ")}`);
  if (ctx.failOn.has("any-change") && changed) reasons.push(`it changes access for ${plural(changedBots, "AI crawler")}`);
  if (reasons.length) {
    command(ctx.io, "error", `robots.txt check failed (fail-on: ${[...ctx.failOn].join(", ")}): ${reasons.join("; ")}.`);
    return 1;
  }
  return 0;
}
