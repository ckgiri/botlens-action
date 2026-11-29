import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { cleanupTemps, FakeGitHub, runAction } from "./helpers.js";

const GOOD = "User-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: CCBot\nUser-agent: Google-Extended\nDisallow: /\n\nUser-agent: *\nAllow: /\n";
const SEARCH_BLOCKED = "User-agent: GPTBot\nUser-agent: OAI-SearchBot\nUser-agent: ClaudeBot\nUser-agent: CCBot\nUser-agent: Google-Extended\nDisallow: /\n\nUser-agent: *\nAllow: /\n";

const gh = new FakeGitHub();
beforeAll(() => gh.start());
afterAll(async () => {
  await gh.stop();
  cleanupTemps();
});
beforeEach(() => gh.reset());

const monitor = (inputs: Record<string, string> = {}) =>
  runAction({ inputs: { mode: "monitor", url: gh.url, ...inputs }, env: { GITHUB_EVENT_NAME: "schedule", GITHUB_API_URL: gh.url, GITHUB_RUN_ID: "42", GITHUB_SERVER_URL: "https://github.com" } });

describe("monitor", () => {
  test("first run creates the tracking issue with hidden state", async () => {
    gh.robots = { status: 200, body: GOOD };
    const r = await monitor();
    expect(r.code).toBe(0);
    expect(r.outputs).toMatchObject({ changed: "false", violation: "false", "search-blocked": "false", "issue-number": "1" });
    expect(gh.issues).toHaveLength(1);
    const issue = gh.issues[0]!;
    expect(issue.title).toBe("botlens: robots.txt monitor");
    expect(issue.body).toContain(`<!-- botlens-action:monitor url=${encodeURIComponent(`${gh.url}/robots.txt`)} -->`);
    expect(issue.body).toMatch(/<!-- botlens-state:\{.*"GPTBot":"blocked".*\} -->/);
    expect(issue.body).toContain("🆕 **First check.**");
    expect(r.summary).toContain("## 🤖 botlens: robots.txt monitor");
    expect(r.summary).toContain("| Training | 🟡 mixed |");
    expect(r.summary).toContain("[run](https://github.com/acme/site/actions/runs/42)");
    expect(gh.requests.some((q) => q.path === "/robots.txt")).toBe(true);
  });

  test("no change: leaves the issue alone", async () => {
    gh.robots = { status: 200, body: GOOD };
    await monitor();
    const writes = gh.writes().length;
    const r = await monitor();
    expect(r.code).toBe(0);
    expect(r.outputs.changed).toBe("false");
    expect(r.summary).toContain("✅ No change since the last check");
    expect(gh.writes()).toHaveLength(writes);
    expect(r.stdout).toContain("Tracking issue #1 is up to date.");
  });

  test("a harmless edit updates the state quietly", async () => {
    gh.robots = { status: 200, body: GOOD };
    await monitor();
    gh.robots = { status: 200, body: `# Updated policy\n${GOOD}` };
    const r = await monitor({ "fail-on": "change" });
    expect(r.code).toBe(0);
    expect(r.outputs.changed).toBe("false");
    expect(gh.issues[0]!.body).toContain("robots.txt was edited since the last check");
    expect(gh.comments).toHaveLength(0);
  });

  test("change: updates the issue, comments the diff, sets outputs, fail-on change", async () => {
    gh.robots = { status: 200, body: GOOD };
    await monitor();
    gh.robots = { status: 200, body: SEARCH_BLOCKED };
    const r = await monitor({ "fail-on": "change" });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("::error::robots.txt monitor failed (fail-on: change): access changed for 1 AI crawler(s)");
    expect(r.outputs).toMatchObject({ changed: "true", "search-blocked": "true", violation: "false", "issue-number": "1" });
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0]!.body).toContain("⚠️ **AI crawler access changed**");
    expect(gh.issues[0]!.body).toMatch(/"OAI-SearchBot":"blocked"/);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.body).toContain("| OAI-SearchBot | OpenAI | AI search | ✅ allowed | 🚫 blocked |");
    expect(gh.comments[0]!.body).toContain("> [!WARNING]");
    expect(gh.comments[0]!.body).toContain("[Workflow run](https://github.com/acme/site/actions/runs/42)");

    // The next run compares with the new state: no change, no new comment.
    const again = await monitor({ "fail-on": "change" });
    expect(again.code).toBe(0);
    expect(again.outputs.changed).toBe("false");
    expect(gh.comments).toHaveLength(1);
  });

  test("a closed tracking issue is reopened on a change", async () => {
    gh.robots = { status: 200, body: GOOD };
    await monitor();
    gh.issues[0]!.state = "closed";
    gh.robots = { status: 200, body: SEARCH_BLOCKED };
    await monitor();
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0]!.state).toBe("open");
  });

  test("expect: violation on the first run, fail-on violation", async () => {
    gh.robots = { status: 200, body: SEARCH_BLOCKED };
    const r = await monitor({ expect: "training: blocked, search: allowed", "fail-on": "violation" });
    expect(r.code).toBe(1);
    expect(r.outputs.violation).toBe("true");
    expect(r.summary).toContain("`training bots: blocked, AI search bots: allowed`");
    expect(r.summary).toContain("❌ Expected AI search bots to be allowed, but OAI-SearchBot is blocked.");
    expect(r.summary).toMatch(/❌ Expected training bots to be blocked, but .*anthropic-ai.* aren't\./);
    expect(gh.issues).toHaveLength(1);

    const none = await monitor({ expect: "training: blocked, search: allowed", "fail-on": "none" });
    expect(none.code).toBe(0);
    expect(none.outputs.violation).toBe("true");
  });

  test("expect: a new violation comments, a matching policy passes", async () => {
    gh.robots = { status: 200, body: GOOD };
    const ok = await monitor({ expect: "GPTBot: blocked\nOAI-SearchBot: allowed", "fail-on": "violation" });
    expect(ok.code).toBe(0);
    expect(ok.summary).toContain("✅ robots.txt matches the expected policy.");
    gh.robots = { status: 200, body: SEARCH_BLOCKED };
    const bad = await monitor({ expect: "GPTBot: blocked\nOAI-SearchBot: allowed", "fail-on": "violation" });
    expect(bad.code).toBe(1);
    expect(gh.comments).toHaveLength(1);
    expect(gh.comments[0]!.body).toContain("❌ Expected OAI-SearchBot to be allowed, but OAI-SearchBot is blocked.");
  });

  test("no robots.txt (404) and server errors", async () => {
    gh.robots = { status: 404, body: "not found" };
    const missing = await monitor();
    expect(missing.code).toBe(0);
    expect(missing.summary).toContain("No robots.txt (HTTP 404)");
    gh.robots = { status: 503, body: "down" };
    const down = await monitor();
    expect(down.code).toBe(1);
    expect(down.stdout).toContain("HTTP 503");
  });

  test("invalid inputs: clear errors", async () => {
    const noUrl = await runAction({ inputs: { mode: "monitor" }, env: { GITHUB_API_URL: gh.url } });
    expect(noUrl.code).toBe(1);
    expect(noUrl.stdout).toContain('mode: monitor needs "url"');
    gh.robots = { status: 200, body: GOOD };
    const badExpect = await monitor({ expect: "training: maybe" });
    expect(badExpect.stdout).toContain('Input "expect" must be a list like "training: blocked, search: allowed", got "training: maybe".');
    const unknown = await monitor({ expect: "robots: blocked" });
    expect(unknown.stdout).toContain('Unknown purpose or bot "robots"');
    const badFail = await monitor({ "fail-on": "search-blocked" });
    expect(badFail.stdout).toContain('Input "fail-on" must be "none", "violation", "change" in monitor mode');
    const badUrl = await monitor({ url: "ftp://example.com" });
    expect(badUrl.stdout).toContain('Input "url" must use http or https');
  });

  test("missing issues permission: explains which permission", async () => {
    gh.robots = { status: 200, body: GOOD };
    gh.failWrites = 403;
    const r = await monitor();
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("issues: write");
  });
});
