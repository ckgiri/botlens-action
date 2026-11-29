import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { analyzeRobots } from "botlens";
import { afterAll, describe, expect, test } from "vitest";
import { globFiles } from "../src/glob.js";
import { parseExpect, readState, robotsUrl, violations } from "../src/monitor.js";
import { parseSince } from "../src/report.js";
import { getBoolean, getInput, setOutput } from "../src/toolkit.js";
import { cleanupTemps, parseOutputs, tempDir } from "./helpers.js";

afterAll(cleanupTemps);

describe("toolkit", () => {
  test("inputs follow GitHub's INPUT_ naming", () => {
    const env = { "INPUT_GITHUB-TOKEN": " t ", INPUT_ISSUE_TITLE: "x", INPUT_VERIFY: "TRUE" };
    expect(getInput(env, "github-token")).toBe("t");
    expect(getInput(env, "issue title")).toBe("x");
    expect(getBoolean(env, "verify", false)).toBe(true);
    expect(getBoolean(env, "issue", true)).toBe(true);
  });

  test("multi-line outputs survive GITHUB_OUTPUT", () => {
    const file = join(tempDir(), "out");
    writeFileSync(file, "");
    const io = { env: { GITHUB_OUTPUT: file }, log: () => {} };
    setOutput(io, "report", "line 1\nline 2\n\nEOF");
    setOutput(io, "changed", "true");
    expect(parseOutputs(readFileSync(file, "utf8"))).toEqual({ report: "line 1\nline 2\n\nEOF", changed: "true" });
  });
});

describe("glob", () => {
  test("*, **, {a,b} and either slash", () => {
    const dir = tempDir();
    for (const f of ["logs/a.log", "logs/a.log.1", "logs/old/b.log.gz", "other/c.txt"]) {
      mkdirSync(join(dir, f, ".."), { recursive: true });
      writeFileSync(join(dir, f), "");
    }
    const rel = (p: string) => globFiles(p, dir).map((f) => f.slice(dir.length + 1).replace(/\\/g, "/"));
    expect(rel("logs/*.log*")).toEqual(["logs/a.log", "logs/a.log.1"]);
    expect(rel("logs/**/*.gz")).toEqual(["logs/old/b.log.gz"]);
    expect(rel("logs\\old\\*.gz")).toEqual(["logs/old/b.log.gz"]);
    expect(rel("{logs,other}/*.{log,txt}")).toEqual(["logs/a.log", "other/c.txt"]);
    expect(rel("logs/a.log")).toEqual(["logs/a.log"]);
    expect(rel("missing/*.log")).toEqual([]);
    expect(globFiles(join(dir, "logs", "*.log"), "/elsewhere")).toHaveLength(1);
  });
});

describe("monitor helpers", () => {
  const analysis = analyzeRobots("User-agent: GPTBot\nDisallow: /\n");

  test("expect: purposes, aliases and bot names", () => {
    expect(parseExpect("training: blocked, AI search: allowed\nGPTBot: BLOCKED", analysis)).toEqual([
      { target: "training", label: "training bots", want: "blocked" },
      { target: "search", label: "AI search bots", want: "allowed" },
      { target: "GPTBot", label: "GPTBot", want: "blocked" },
    ]);
    expect(violations(analysis, parseExpect("GPTBot: blocked, search: allowed", analysis))).toEqual([]);
    expect(violations(analysis, parseExpect("GPTBot: allowed", analysis))).toEqual(["Expected GPTBot to be allowed, but GPTBot is blocked."]);
    expect(parseExpect("", analysis)).toEqual([]);
  });

  test("robots URL from a site, a host or a full URL", () => {
    expect(robotsUrl("https://example.com").href).toBe("https://example.com/robots.txt");
    expect(robotsUrl("example.com").href).toBe("https://example.com/robots.txt");
    expect(robotsUrl("https://example.com/en/robots.txt").href).toBe("https://example.com/en/robots.txt");
  });

  test("state block tolerates garbage", () => {
    expect(readState("no state here")).toBeUndefined();
    expect(readState("<!-- botlens-state:{oops} -->")).toBeUndefined();
  });

  test("since", () => {
    expect(parseSince("7d", 10 * 86_400_000)).toBe(3 * 86_400_000);
    expect(parseSince("2026-11-01", 0)).toBe(Date.parse("2026-11-01"));
  });
});
