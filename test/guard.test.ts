import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { commit, cleanupTemps, FakeGitHub, git, prEvent, prRepo, runAction, tempDir, TOKEN, type RunOptions } from "./helpers.js";

const OPEN = "User-agent: *\nDisallow: /admin/\n";
const BLOCK_TRAINING = "User-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: CCBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin/\n";
// The classic mistake: blocking "all OpenAI and Perplexity bots" also blocks the ones that send visitors.
const BLOCK_ALL_AI = "User-agent: GPTBot\nUser-agent: OAI-SearchBot\nUser-agent: ClaudeBot\nUser-agent: PerplexityBot\nUser-agent: CCBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin/\n";
const MARKER = "<!-- botlens-action:robots-guard -->";

const gh = new FakeGitHub();
beforeAll(() => gh.start());
afterAll(async () => {
  await gh.stop();
  cleanupTemps();
});
beforeEach(() => gh.reset());

function guard(repo: { dir: string; baseSha: string; headSha: string }, inputs: Record<string, string> = {}, via: RunOptions["via"] = "source") {
  return runAction({
    via,
    inputs: { mode: "robots-guard", ...inputs },
    env: { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: prEvent(repo.dir, repo.baseSha, repo.headSha), GITHUB_WORKSPACE: repo.dir, GITHUB_API_URL: gh.url },
  });
}

describe("robots-guard", () => {
  test("blocking AI search bots: verdict, warning, tables, findings, outputs, one PR comment", async () => {
    const repo = prRepo({ "public/robots.txt": OPEN }, { "public/robots.txt": BLOCK_ALL_AI });
    const r = await guard(repo);
    expect(r.code).toBe(0);
    expect(r.outputs.changed).toBe("true");
    expect(r.outputs["search-blocked"]).toBe("true");
    expect(r.outputs.report).toContain("This pull request blocks AI search crawlers");
    expect(r.summary).toContain("## 🤖 botlens: robots.txt check");
    expect(r.summary).toContain("> [!WARNING]");
    expect(r.summary).toContain("**OAI-SearchBot** (powers ChatGPT search)");
    expect(r.summary).toContain("| OAI-SearchBot | OpenAI | AI search | 🟡 partial | 🚫 blocked |");
    expect(r.summary).toContain("| AI search | 🟡 partial | **🟡 mixed** |");
    expect(r.summary).toContain("#### botlens findings for the new robots.txt");
    expect(r.summary).toContain("If you only want to stop AI training, block GPTBot and allow OAI-SearchBot.");
    expect(r.summary).toContain("### `public/robots.txt` (modified)");

    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.issue).toBe(7);
    expect(gh.comments[0]!.body.startsWith(MARKER)).toBe(true);
    expect(gh.requests.every((q) => q.path === "/robots.txt" || q.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(r.stdout).not.toContain(TOKEN);
  });

  test("a second run updates the same comment instead of adding one", async () => {
    const repo = prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_ALL_AI });
    await guard(repo);
    expect(gh.comments).toHaveLength(1);
    const firstId = gh.comments[0]!.id;
    // The PR gets another push that keeps the search bots allowed.
    const headSha = commit(repo.dir, { "robots.txt": BLOCK_TRAINING }, "fix");
    const r = await guard({ ...repo, headSha });
    expect(r.code).toBe(0);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.id).toBe(firstId);
    expect(gh.writes().map((w) => w.method)).toEqual(["POST", "PATCH"]);
    expect(gh.comments[0]!.body).toContain("changes what 3 AI crawlers can access");
    expect(gh.comments[0]!.body).not.toContain("[!WARNING]");
    expect(r.outputs["search-blocked"]).toBe("false");
    expect(r.stdout).toContain("Updated the PR comment");
  });

  test("fail-on: exit codes", async () => {
    const search = prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_ALL_AI });
    const training = prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_TRAINING });
    const harmless = prRepo({ "robots.txt": OPEN }, { "robots.txt": `# Our crawler policy\n${OPEN}` });

    expect((await guard(search, { "fail-on": "none" })).code).toBe(0);
    const failed = await guard(search, { "fail-on": "search-blocked" });
    expect(failed.code).toBe(1);
    expect(failed.stdout).toContain("::error::robots.txt check failed (fail-on: search-blocked): it blocks AI search crawlers: OAI-SearchBot, PerplexityBot.");
    expect((await guard(search, { "fail-on": "any-change" })).code).toBe(1);

    expect((await guard(training, { "fail-on": "search-blocked" })).code).toBe(0);
    expect((await guard(training, { "fail-on": "any-change" })).code).toBe(1);

    const edit = await guard(harmless, { "fail-on": "search-blocked, any-change" });
    expect(edit.code).toBe(0);
    expect(edit.outputs.changed).toBe("false");
    expect(edit.summary).toContain("robots.txt is edited, but no AI crawler's access changes.");
  });

  test("added robots.txt", async () => {
    const r = await guard(prRepo({}, { "static/robots.txt": BLOCK_TRAINING }));
    expect(r.code).toBe(0);
    expect(r.summary).toContain("### `static/robots.txt` (new file)");
    expect(r.summary).toContain("A new robots.txt. Before it, every crawler could crawl everything.");
    expect(r.summary).toContain("🚫 **Newly blocked:** GPTBot, ClaudeBot, CCBot");
    expect(r.outputs.changed).toBe("true");
    expect(r.outputs["search-blocked"]).toBe("false");
    expect(gh.comments).toHaveLength(1);
  });

  test("deleted robots.txt", async () => {
    const r = await guard(prRepo({ "robots.txt": BLOCK_TRAINING }, { "robots.txt": null }));
    expect(r.code).toBe(0);
    expect(r.summary).toContain("### `robots.txt` (deleted)");
    expect(r.summary).toContain("robots.txt is removed: every crawler, including AI training bots, may crawl everything.");
    expect(r.summary).toContain("✅ **Newly allowed:** GPTBot, ClaudeBot, CCBot");
    expect(r.summary).not.toContain("findings for the new robots.txt");
    expect(r.outputs.changed).toBe("true");
  });

  test("unchanged robots.txt: summary note, no comment", async () => {
    const r = await guard(prRepo({ "public/robots.txt": OPEN }, { "src/index.ts": "export {};\n" }));
    expect(r.code).toBe(0);
    expect(r.outputs.changed).toBe("false");
    expect(r.outputs["search-blocked"]).toBe("false");
    expect(r.summary).toContain("✅ This pull request doesn't change robots.txt (checked: `public/robots.txt`).");
    expect(gh.comments).toHaveLength(0);
    expect(gh.writes()).toHaveLength(0);
    expect(r.stdout).toContain("No robots.txt changes in this pull request.");
  });

  test("a reverted change replaces the earlier comment's advice", async () => {
    const repo = prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_ALL_AI });
    await guard(repo);
    const headSha = commit(repo.dir, { "robots.txt": OPEN }, "revert");
    const r = await guard({ ...repo, headSha });
    expect(r.code).toBe(0);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.body).toContain("doesn't change robots.txt");
    expect(gh.comments[0]!.body.startsWith(MARKER)).toBe(true);
  });

  test("dynamic Next.js app/robots.ts: explains and suggests monitor", async () => {
    const before = 'export default function robots() {\n  return { rules: { userAgent: "*", allow: "/" } };\n}\n';
    const after = 'export default function robots() {\n  return { rules: [{ userAgent: "GPTBot", disallow: "/" }, { userAgent: "*", allow: "/" }] };\n}\n';
    const r = await guard(prRepo({ "app/robots.ts": before }, { "app/robots.ts": after }));
    expect(r.code).toBe(0);
    expect(r.summary).toContain("### `app/robots.ts` (generated at runtime)");
    expect(r.summary).toContain("can't be checked from the code");
    expect(r.summary).toContain("`mode: monitor`");
    expect(r.outputs.changed).toBe("false");
    expect(gh.comments).toHaveLength(1);
  });

  test("custom path input", async () => {
    const repo = prRepo({ "site/web/robots.txt": OPEN, "robots.txt": OPEN }, { "site/web/robots.txt": BLOCK_TRAINING, "robots.txt": BLOCK_ALL_AI });
    const r = await guard(repo, { path: "site/web/robots.txt" });
    expect(r.summary).toContain("`site/web/robots.txt`");
    expect(r.summary).not.toContain("### `robots.txt`");
    expect(r.outputs["search-blocked"]).toBe("false");
  });

  test("shallow checkout: fetches the base commit", async () => {
    const origin = prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_ALL_AI });
    const clone = tempDir("botlens-clone-");
    git(clone, "clone", "-q", "--depth=1", `file://${origin.dir.replace(/\\/g, "/")}`, ".");
    expect(() => git(clone, "cat-file", "-e", `${origin.baseSha}^{commit}`)).toThrow();
    const r = await guard({ dir: clone, baseSha: origin.baseSha, headSha: origin.headSha });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(`Base commit ${origin.baseSha.slice(0, 7)} isn't in the checkout. Fetching it`);
    expect(r.outputs["search-blocked"]).toBe("true");
  });

  test("missing base commit without a remote: clear error", async () => {
    const repo = prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_ALL_AI });
    const r = await guard({ ...repo, baseSha: "0123456789abcdef0123456789abcdef01234567" });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('Use actions/checkout with "fetch-depth: 0"');
  });

  test("read-only token (fork PR): warns, keeps the summary, still passes", async () => {
    gh.failWrites = 403;
    const r = await guard(prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_ALL_AI }));
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("::warning::Couldn't post the PR comment");
    expect(r.stdout).toContain("pull-requests: write");
    expect(r.summary).toContain("> [!WARNING]");
  });

  test("comment: false writes the summary only", async () => {
    const r = await guard(prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_ALL_AI }), { comment: "false" });
    expect(r.code).toBe(0);
    expect(gh.requests).toHaveLength(0);
    expect(r.summary).toContain("blocks AI search crawlers");
  });

  test("non-PR event: clear error", async () => {
    const r = await runAction({ inputs: { mode: "robots-guard" }, env: { GITHUB_EVENT_NAME: "push", GITHUB_API_URL: gh.url } });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('::error::mode: robots-guard runs on pull requests, but this is a "push" event.');
  });

  test("invalid inputs: clear errors", async () => {
    const repo = prRepo({ "robots.txt": OPEN }, { "robots.txt": BLOCK_ALL_AI });
    const badFail = await guard(repo, { "fail-on": "violation" });
    expect(badFail.code).toBe(1);
    expect(badFail.stdout).toContain('Input "fail-on" must be "none", "search-blocked", "any-change" in robots-guard mode, got "violation".');
    const noMode = await runAction({ inputs: { mode: "" } });
    expect(noMode.code).toBe(1);
    expect(noMode.stdout).toContain('Input "mode" is required');
    const badMode = await runAction({ inputs: { mode: "guard" } });
    expect(badMode.stdout).toContain('Input "mode" must be robots-guard, monitor or report, got "guard".');
  });
});
