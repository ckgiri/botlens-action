import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { cleanupTemps, FakeGitHub, FIXTURES, runAction, seedIpRanges, tempDir } from "./helpers.js";

const gh = new FakeGitHub();
beforeAll(() => gh.start());
afterAll(async () => {
  await gh.stop();
  cleanupTemps();
});
beforeEach(() => gh.reset());

/** A workspace with the logs a previous step "downloaded". */
function workspace() {
  const dir = tempDir("botlens-ws-");
  mkdirSync(join(dir, "logs"), { recursive: true });
  const log = readFileSync(join(FIXTURES, "access.log"), "utf8").split("\n").filter(Boolean);
  const half = Math.floor(log.length / 2);
  writeFileSync(join(dir, "logs", "access.log.1"), `${log.slice(0, half).join("\n")}\n`);
  writeFileSync(join(dir, "logs", "access.log.2.gz"), gzipSync(`${log.slice(half).join("\n")}\n`));
  copyFileSync(join(FIXTURES, "access.log"), join(dir, "full.log"));
  return dir;
}

const report = (dir: string, inputs: Record<string, string>, env: Record<string, string> = {}) =>
  runAction({ inputs: { mode: "report", ...inputs }, env: { GITHUB_EVENT_NAME: "schedule", GITHUB_WORKSPACE: dir, GITHUB_API_URL: gh.url, ...env } });

describe("report", () => {
  test("realistic logs with verify: crawlers, a fake GPTBot, visits from ChatGPT and Perplexity", async () => {
    const dir = workspace();
    const runnerTemp = tempDir("botlens-runner-");
    // Mocked official IP lists (botlens reads its cache first, so no network is used).
    seedIpRanges(runnerTemp);
    const r = await report(dir, { logs: "logs/access.log*", verify: "true" }, { RUNNER_TEMP: runnerTemp });
    expect(r.code).toBe(0);
    expect(r.outputs.requests).toBe("643");
    expect(r.outputs["ai-requests"]).toBe("391");
    expect(r.outputs["ai-visits"]).toBe("27");
    expect(r.outputs["fake-requests"]).toBe("34");
    const stats = JSON.parse(r.outputs.stats!);
    expect(stats).toMatchObject({ files: 2, bots: { GPTBot: 174, ClaudeBot: 95, PerplexityBot: 28 }, visitsFrom: { ChatGPT: 18, Perplexity: 9 } });

    expect(r.summary).toContain("## botlens: AI crawler report");
    expect(r.summary).toContain("| GPTBot | OpenAI | training | 174 | 9.5 MB | 0.0% | ✓ 80.5% ✗ 34 fake |");
    expect(r.summary).toContain("| OAI-SearchBot | OpenAI | AI search | 18 | 695 KB | 0.0% | ✓ 100.0% |");
    expect(r.summary).toContain("| PerplexityBot | Perplexity | AI search | 28 | 1.1 MB | 0.0% | ✓ 100.0% |");
    expect(r.summary).toContain("| ClaudeBot | Anthropic | training | 95 | 5.6 MB | 0.0% | can't verify |");
    expect(r.summary).toContain("| OpenAI | 164 | 18 | 9 |");
    expect(r.summary).toContain("Visits from: ChatGPT 18 · Perplexity 9");
    expect(r.summary).toContain("34 request(s) claimed to be GPTBot but came from IPs OpenAI doesn't use");
    expect(r.summary).toContain("2 log files · bots verified");
    expect(r.outputs.report).toBe(r.summary.trimEnd());
    expect(gh.requests).toHaveLength(0);
  });

  test("comma- and newline-separated globs, since, compare", async () => {
    const dir = workspace();
    const r = await report(dir, { logs: "logs/access.log.1,\nlogs/*.gz", since: "2026-11-25", compare: "3d" });
    expect(r.code).toBe(0);
    expect(Number(r.outputs.requests)).toBeLessThan(643);
    expect(Number(r.outputs.requests)).toBeGreaterThan(200);
    expect(r.summary).toContain("Run with --verify");
    expect(r.stdout).toContain("Reading 2 log file(s): logs/access.log.1, logs/access.log.2.gz");
  });

  test("robots-url: policy per bot from a live robots.txt", async () => {
    gh.robots = { status: 200, body: "User-agent: Bytespider\nDisallow: /\n" };
    const r = await report(workspace(), { logs: "full.log", "robots-url": gh.url });
    expect(r.code).toBe(0);
    expect(r.summary).toMatch(/Bytespider made 70 request\(s\) to paths your robots.txt disallows/);
    expect(gh.requests.map((q) => q.path)).toEqual(["/robots.txt"]);
  });

  test("issue: true creates one issue, then updates it", async () => {
    const dir = workspace();
    const first = await report(dir, { logs: "full.log", issue: "true" });
    expect(first.code).toBe(0);
    expect(first.outputs["issue-number"]).toBe("1");
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0]!.title).toBe("botlens: AI crawler report");
    expect(gh.issues[0]!.body).toContain("<!-- botlens-action:report -->");
    const second = await report(dir, { logs: "full.log", issue: "true", "issue-title": "Weekly AI crawlers" });
    expect(second.code).toBe(0);
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0]!.title).toBe("Weekly AI crawlers");
    expect(second.stdout).toContain("Updated issue #1");
  });

  test("invalid inputs: clear errors", async () => {
    const dir = workspace();
    expect((await report(dir, {})).stdout).toContain('mode: report needs "logs"');
    const none = await report(dir, { logs: "nginx/*.log" });
    expect(none.code).toBe(1);
    expect(none.stdout).toContain('No log files match "nginx/*.log"');
    expect((await report(dir, { logs: "full.log", since: "last week" })).stdout).toContain('Input "since" must look like 7d, 24h or a date');
    expect((await report(dir, { logs: "full.log", verify: "maybe" })).stdout).toContain('Input "verify" must be true or false, got "maybe".');
    expect((await report(dir, { logs: "full.log", "robots-url": "example.com" })).stdout).toContain('Input "robots-url" must start with http');
    expect((await report(dir, { logs: "full.log", "fail-on": "change" })).stdout).toContain('Input "fail-on" must be "none" in report mode');
  });
});
