// The bundled dist/index.js, run in a node subprocess exactly as the runner does.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { cleanupTemps, FakeGitHub, FIXTURES, prEvent, prRepo, ROOT, runAction, seedIpRanges, tempDir } from "./helpers.js";

const gh = new FakeGitHub();
beforeAll(() => gh.start());
afterAll(async () => {
  await gh.stop();
  cleanupTemps();
});
beforeEach(() => gh.reset());

describe("dist/index.js", () => {
  test("is in sync with src/", () => {
    const out = execFileSync(process.execPath, [join(ROOT, "scripts", "build.mjs"), "--check"], { cwd: ROOT, encoding: "utf8" });
    expect(out).toContain("dist/ is up to date.");
  });

  test("robots-guard: comment, summary, outputs, fail-on", async () => {
    const repo = prRepo({ "robots.txt": "User-agent: *\nAllow: /\n" }, { "robots.txt": "User-agent: GPTBot\nUser-agent: PerplexityBot\nDisallow: /\n" });
    const env = { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: prEvent(repo.dir, repo.baseSha, repo.headSha), GITHUB_WORKSPACE: repo.dir, GITHUB_API_URL: gh.url };
    const r = await runAction({ via: "dist", inputs: { mode: "robots-guard" }, env });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("botlens-action: robots-guard");
    expect(r.outputs).toMatchObject({ changed: "true", "search-blocked": "true" });
    expect(r.summary).toContain("**PerplexityBot** (powers Perplexity answers)");
    expect(r.summary).toContain("Checked with [botlens](https://www.npmjs.com/package/botlens) 1.2.0");
    expect(gh.comments).toHaveLength(1);

    const failed = await runAction({ via: "dist", inputs: { mode: "robots-guard", "fail-on": "search-blocked" }, env });
    expect(failed.code).toBe(1);
    expect(gh.comments).toHaveLength(1);
  });

  test("monitor: first run, then a change", async () => {
    const env = { GITHUB_EVENT_NAME: "schedule", GITHUB_API_URL: gh.url };
    gh.robots = { status: 200, body: "User-agent: GPTBot\nDisallow: /\n" };
    const first = await runAction({ via: "dist", inputs: { mode: "monitor", url: gh.url, expect: "search: allowed", "fail-on": "violation" }, env });
    expect(first.code).toBe(0);
    expect(first.outputs).toMatchObject({ changed: "false", violation: "false", "issue-number": "1" });
    gh.robots = { status: 200, body: "User-agent: GPTBot\nUser-agent: OAI-SearchBot\nDisallow: /\n" };
    const second = await runAction({ via: "dist", inputs: { mode: "monitor", url: gh.url, expect: "search: allowed", "fail-on": "violation" }, env });
    expect(second.code).toBe(1);
    expect(second.outputs).toMatchObject({ changed: "true", violation: "true", "search-blocked": "true" });
    expect(gh.comments).toHaveLength(1);
  });

  test("report: verified bots and AI referrals", async () => {
    const dir = tempDir("botlens-ws-");
    mkdirSync(join(dir, "logs"));
    copyFileSync(join(FIXTURES, "access.log"), join(dir, "logs", "access.log"));
    const runnerTemp = tempDir("botlens-runner-");
    seedIpRanges(runnerTemp);
    const r = await runAction({ via: "dist", inputs: { mode: "report", logs: "logs/*.log", verify: "true" }, env: { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_WORKSPACE: dir, GITHUB_API_URL: gh.url, RUNNER_TEMP: runnerTemp } });
    expect(r.code).toBe(0);
    expect(r.outputs).toMatchObject({ requests: "643", "ai-requests": "391", "ai-visits": "27", "fake-requests": "34" });
    expect(r.summary).toContain("✓ 80.5% ✗ 34 fake");
  });
});
