// Test harness: a fake GitHub REST API + robots.txt host, temp git repos, and a runner that
// sets the same environment GitHub Actions gives a JavaScript action.
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../src/run.js";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURES = join(ROOT, "test", "fixtures");
export const TOKEN = "ghs_testtoken0123456789";
export const REPO = "acme/site";

const temps: string[] = [];
export function tempDir(prefix = "botlens-action-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
export function cleanupTemps(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

// ---------------------------------------------------------------- fake GitHub + robots host

export interface FakeComment {
  id: number;
  issue: number;
  body: string;
}
export interface FakeIssue {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  pull_request?: unknown;
}
export interface RecordedRequest {
  method: string;
  path: string;
  auth: string | undefined;
  body?: any;
}

export class FakeGitHub {
  server!: Server;
  url = "";
  comments: FakeComment[] = [];
  issues: FakeIssue[] = [];
  requests: RecordedRequest[] = [];
  /** What GET /robots.txt serves. */
  robots: { status: number; body: string } = { status: 200, body: "User-agent: *\nDisallow:\n" };
  /** Force an HTTP status on API writes (e.g. 403 for a fork's read-only token). */
  failWrites?: number;
  private nextId = 1000;

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    // Long keep-alive, like api.github.com: avoids racing a closing socket on a slow, busy machine.
    this.server.keepAliveTimeout = 60_000;
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    const address = this.server.address();
    this.url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    return this;
  }

  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  reset(): void {
    this.comments = [];
    this.issues = [];
    this.requests = [];
    this.failWrites = undefined;
    this.robots = { status: 200, body: "User-agent: *\nDisallow:\n" };
  }

  writes(): RecordedRequest[] {
    return this.requests.filter((r) => r.method !== "GET" && r.path.startsWith("/repos/"));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const url = new URL(req.url ?? "/", this.url);
    const body = raw ? JSON.parse(raw) : undefined;
    const method = req.method ?? "GET";
    this.requests.push({ method, path: url.pathname + url.search, auth: req.headers.authorization, body });
    const send = (status: number, data?: unknown) => {
      res.writeHead(status, { "content-type": data === undefined ? "text/plain" : "application/json" });
      res.end(data === undefined ? "" : JSON.stringify(data));
    };

    if (url.pathname === "/robots.txt") {
      res.writeHead(this.robots.status, { "content-type": "text/plain" });
      res.end(this.robots.body);
      return;
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: "Bad credentials" });
    if (method !== "GET" && this.failWrites) return send(this.failWrites, { message: "Resource not accessible by integration" });
    const page = Number(url.searchParams.get("page") ?? "1");
    const paged = <T>(items: T[]) => items.slice((page - 1) * 100, page * 100);
    const base = `/repos/${REPO}`;
    let m: RegExpExecArray | null;

    if ((m = new RegExp(`^${base}/issues/(\\d+)/comments$`).exec(url.pathname))) {
      const issue = Number(m[1]);
      if (method === "GET") return send(200, paged(this.comments.filter((c) => c.issue === issue)));
      if (method === "POST") {
        const comment = { id: this.nextId++, issue, body: String(body.body) };
        this.comments.push(comment);
        return send(201, { ...comment, html_url: `https://github.com/${REPO}/issues/${issue}#issuecomment-${comment.id}` });
      }
    }
    if ((m = new RegExp(`^${base}/issues/comments/(\\d+)$`).exec(url.pathname)) && method === "PATCH") {
      const comment = this.comments.find((c) => c.id === Number(m![1]));
      if (!comment) return send(404, { message: "Not Found" });
      comment.body = String(body.body);
      return send(200, comment);
    }
    if (url.pathname === `${base}/issues`) {
      if (method === "GET") {
        const state = url.searchParams.get("state") ?? "open";
        const list = this.issues.filter((i) => state === "all" || i.state === state).sort((a, b) => b.number - a.number);
        return send(200, paged(list));
      }
      if (method === "POST") {
        const issue: FakeIssue = { number: this.issues.length + 1, title: String(body.title), body: String(body.body ?? ""), state: "open" };
        this.issues.push(issue);
        return send(201, { ...issue, html_url: `https://github.com/${REPO}/issues/${issue.number}` });
      }
    }
    if ((m = new RegExp(`^${base}/issues/(\\d+)$`).exec(url.pathname)) && method === "PATCH") {
      const issue = this.issues.find((i) => i.number === Number(m![1]));
      if (!issue) return send(404, { message: "Not Found" });
      Object.assign(issue, body);
      return send(200, issue);
    }
    send(404, { message: `No mock for ${method} ${url.pathname}` });
  }
}

// ---------------------------------------------------------------- git

export const GIT_ID = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"];
export const git = (cwd: string, ...args: string[]) => execFileSync("git", [...GIT_ID, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Write files (null deletes) and commit them. Returns the commit sha. */
export function commit(dir: string, files: Record<string, string | null>, message: string): string {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) {
      if (existsSync(full)) git(dir, "rm", "-q", path);
    } else {
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
      git(dir, "add", path);
    }
  }
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

/** A repo with a base commit and a PR commit on top, like the merge commit actions/checkout gives. */
export function prRepo(base: Record<string, string | null>, head: Record<string, string | null>) {
  const dir = tempDir("botlens-repo-");
  git(dir, "init", "-q", "-b", "main");
  const baseSha = commit(dir, { "README.md": "# site\n", ...base }, "base");
  const headSha = commit(dir, head, "pull request");
  return { dir, baseSha, headSha };
}

export function prEvent(dir: string, baseSha: string, headSha: string, number = 7): string {
  const path = join(tempDir("botlens-event-"), "event.json");
  writeFileSync(path, JSON.stringify({ action: "synchronize", number, pull_request: { number, base: { sha: baseSha, ref: "main" }, head: { sha: headSha, ref: "feature" } }, repository: { full_name: REPO } }));
  return path;
}

// ---------------------------------------------------------------- running the action

export interface RunResult {
  code: number;
  stdout: string;
  outputs: Record<string, string>;
  summary: string;
}

/** Parse GITHUB_OUTPUT (name<<DELIM ... DELIM blocks). */
export function parseOutputs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^([^<]+)<<(.+)$/.exec(lines[i]!);
    if (!m) continue;
    const value: string[] = [];
    for (i++; i < lines.length && lines[i] !== m[2]; i++) value.push(lines[i]!);
    out[m[1]!] = value.join("\n");
  }
  return out;
}

/** Seed botlens's IP-range cache so verify: true needs no network. */
export function seedIpRanges(runnerTemp: string): void {
  const cache = join(runnerTemp, "botlens-cache");
  mkdirSync(cache, { recursive: true });
  const ranges = JSON.parse(readFileSync(join(FIXTURES, "ip-ranges.json"), "utf8")) as Record<string, unknown>;
  for (const [url, data] of Object.entries(ranges)) {
    const file = join(cache, `${createHash("sha1").update(url).digest("hex")}.json`);
    writeFileSync(file, JSON.stringify(data));
    const now = new Date();
    utimesSync(file, now, now);
  }
}

export interface RunOptions {
  inputs: Record<string, string>;
  env?: Record<string, string>;
  /** "source" runs src/ in-process; "dist" runs the bundled dist/index.js in a node subprocess. */
  via?: "source" | "dist";
}

/** Run the action the way the runner does: INPUT_* variables, GITHUB_OUTPUT and GITHUB_STEP_SUMMARY files. */
export async function runAction({ inputs, env = {}, via = "source" }: RunOptions): Promise<RunResult> {
  const dir = tempDir("botlens-run-");
  const outputFile = join(dir, "output.txt");
  const summaryFile = join(dir, "summary.md");
  writeFileSync(outputFile, "");
  writeFileSync(summaryFile, "");
  const fullEnv: Record<string, string> = {
    GITHUB_ACTIONS: "true",
    GITHUB_REPOSITORY: REPO,
    GITHUB_OUTPUT: outputFile,
    GITHUB_STEP_SUMMARY: summaryFile,
    RUNNER_TEMP: dir,
    ...env,
  };
  // GitHub's convention: INPUT_ + name upper-cased, spaces to underscores, dashes kept.
  for (const [name, value] of Object.entries(inputs)) fullEnv[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] = value;
  if (fullEnv["INPUT_GITHUB-TOKEN"] === undefined) fullEnv["INPUT_GITHUB-TOKEN"] = TOKEN;
  if (fullEnv["INPUT_FAIL-ON"] === undefined) fullEnv["INPUT_FAIL-ON"] = "none";

  let code: number;
  let stdout = "";
  if (via === "source") {
    code = await run({ env: fullEnv, log: (line) => (stdout += `${line}\n`) });
  } else {
    const child = spawn(process.execPath, [join(ROOT, "dist", "index.js")], {
      cwd: fullEnv.GITHUB_WORKSPACE ?? dir,
      env: { ...pickEnv("PATH", "SystemRoot", "HOME", "USERPROFILE", "TEMP", "TMP"), ...fullEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stdout += d));
    code = await new Promise<number>((resolve) => child.on("close", (c) => resolve(c ?? 1)));
  }
  return { code, stdout, outputs: parseOutputs(readFileSync(outputFile, "utf8")), summary: readFileSync(summaryFile, "utf8") };
}

export const fixture = (name: string) => readFileSync(join(FIXTURES, name), "utf8");

/** A few system variables a subprocess needs (git, temp dirs), and nothing else from this shell. */
function pickEnv(...names: string[]): Record<string, string> {
  return Object.fromEntries(names.filter((n) => process.env[n] !== undefined).map((n) => [n, process.env[n]!]));
}
