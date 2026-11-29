// botlens-action, bundled with botlens 1.2.0. Source: https://github.com/ckgiri/botlens-action

// src/context.ts
import { readFileSync } from "node:fs";

// src/toolkit.ts
import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
var ActionError = class extends Error {
};
var defaultIo = () => ({ env: process.env, log: (line) => process.stdout.write(`${line}
`) });
function getInput(env, name) {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}
function getBoolean(env, name, fallback) {
  const value = getInput(env, name).toLowerCase();
  if (!value) return fallback;
  if (["true", "yes", "1", "on"].includes(value)) return true;
  if (["false", "no", "0", "off"].includes(value)) return false;
  throw new ActionError(`Input "${name}" must be true or false, got "${value}".`);
}
var splitList = (value) => value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
var escapeData = (s) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
var command = (io, name, message) => io.log(`::${name}::${escapeData(message)}`);
function setOutput(io, name, value) {
  const file = io.env.GITHUB_OUTPUT;
  if (!file) {
    io.log(`output ${name}=${value.length > 200 ? `${value.slice(0, 200)}\u2026` : value}`);
    return;
  }
  let delimiter = `botlens_${randomBytes(8).toString("hex")}`;
  while (value.includes(delimiter)) delimiter = `botlens_${randomBytes(8).toString("hex")}`;
  appendFileSync(file, `${name}<<${delimiter}
${value}
${delimiter}
`, "utf8");
}
function writeSummary(io, markdown2) {
  const file = io.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown2}
`, "utf8");
}

// src/github.ts
var GitHubApiError = class extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
};
var GitHub = class {
  constructor(token, repo, apiUrl = "https://api.github.com") {
    this.token = token;
    this.repo = repo;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new ActionError(`GITHUB_REPOSITORY should look like owner/repo, got "${repo}".`);
    this.base = apiUrl.replace(/\/+$/, "");
  }
  base;
  async request(method, path, body) {
    if (!this.token) throw new ActionError('No GitHub token. Pass "github-token" (the default is ${{ github.token }}).');
    const send = () => fetch(`${this.base}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${this.token}`,
        "x-github-api-version": "2022-11-28",
        "user-agent": "botlens-action",
        ...body === void 0 ? {} : { "content-type": "application/json" }
      },
      body: body === void 0 ? void 0 : JSON.stringify(body),
      signal: AbortSignal.timeout(3e4)
    });
    let res;
    try {
      res = await send();
    } catch (error) {
      if (method === "POST") throw networkError(method, path, error);
      await new Promise((r) => setTimeout(r, 1e3));
      try {
        res = await send();
      } catch (again) {
        throw networkError(method, path, again);
      }
    }
    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.json()).message ?? "";
      } catch {
      }
      throw new GitHubApiError(`GitHub API ${method} ${path} failed: HTTP ${res.status}${detail ? ` (${detail})` : ""}`, res.status);
    }
    return res.status === 204 ? void 0 : await res.json();
  }
  /** Every page of a list endpoint (100 per page, up to 3,000 items). */
  async paginate(path) {
    const all = [];
    for (let page = 1; page <= 30; page++) {
      const items = await this.request("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      all.push(...items);
      if (items.length < 100) break;
    }
    return all;
  }
  /** Create or update the one comment on an issue or PR that contains `marker`. */
  async upsertComment(issue, marker, body) {
    const existing = await this.findComment(issue, marker);
    if (existing) {
      const comment2 = await this.request("PATCH", `/repos/${this.repo}/issues/comments/${existing.id}`, { body });
      return { comment: comment2, created: false };
    }
    const comment = await this.request("POST", `/repos/${this.repo}/issues/${issue}/comments`, { body });
    return { comment, created: true };
  }
  async findComment(issue, marker) {
    const comments = await this.paginate(`/repos/${this.repo}/issues/${issue}/comments`);
    return comments.find((c) => c.body?.includes(marker));
  }
  /**
   * The issue whose body contains `marker`, preferring an open one, newest first.
   * Found by marker, not label: a token without push access can't set labels.
   */
  async findIssue(marker) {
    const issues = await this.paginate(`/repos/${this.repo}/issues?state=all&sort=created&direction=desc`);
    const matches = issues.filter((i) => !i.pull_request && i.body?.includes(marker));
    return matches.find((i) => i.state === "open") ?? matches[0];
  }
  createIssue(title, body) {
    return this.request("POST", `/repos/${this.repo}/issues`, { title, body });
  }
  updateIssue(number, fields) {
    return this.request("PATCH", `/repos/${this.repo}/issues/${number}`, fields);
  }
  comment(issue, body) {
    return this.request("POST", `/repos/${this.repo}/issues/${issue}/comments`, { body });
  }
};
function networkError(method, path, error) {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : error instanceof Error ? error.message : String(error);
  return new GitHubApiError(`GitHub API ${method} ${path} failed: ${cause}`, 0);
}
function permissionHint(error, permission) {
  const status = error instanceof GitHubApiError ? error.status : 0;
  const message = error instanceof Error ? error.message : String(error);
  if (status === 403 || status === 404) {
    return `${message}. Give the job "permissions: ${permission}". Pull requests from forks get a read-only token, so their comment can't be posted; the job summary still has the report.`;
  }
  return message;
}

// src/context.ts
var BOTLENS_VERSION = true ? "1.2.0" : "dev";
var footer = (extra = "") => `<sub>${extra ? `${extra} \xB7 ` : ""}Checked with [botlens](https://www.npmjs.com/package/botlens) ${BOTLENS_VERSION} \xB7 [botlens-action](https://github.com/ckgiri/botlens-action)</sub>`;
function readEvent(env) {
  const path = env.GITHUB_EVENT_PATH;
  if (!path) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new ActionError(`Couldn't read the event payload at GITHUB_EVENT_PATH: ${error instanceof Error ? error.message : String(error)}`);
  }
}
function parseFailOn(value, allowed, mode) {
  const items = splitList(value.toLowerCase());
  const set = /* @__PURE__ */ new Set();
  for (const item of items.length ? items : ["none"]) {
    if (!allowed.includes(item)) {
      throw new ActionError(`Input "fail-on" must be ${allowed.map((a) => `"${a}"`).join(", ")} in ${mode} mode, got "${item}".`);
    }
    set.add(item);
  }
  if (set.size > 1) set.delete("none");
  return set;
}
function createContext(io, allowedFailOn, mode) {
  const env = io.env;
  const token = getInput(env, "github-token");
  let client;
  return {
    io,
    env,
    workspace: env.GITHUB_WORKSPACE || process.cwd(),
    repo: env.GITHUB_REPOSITORY ?? "",
    eventName: env.GITHUB_EVENT_NAME ?? "",
    event: readEvent(env),
    token,
    failOn: parseFailOn(getInput(env, "fail-on"), allowedFailOn, mode),
    github() {
      if (!client) {
        if (!env.GITHUB_REPOSITORY) throw new ActionError("GITHUB_REPOSITORY isn't set. Run this inside GitHub Actions.");
        client = new GitHub(token, env.GITHUB_REPOSITORY, env.GITHUB_API_URL || "https://api.github.com");
      }
      return client;
    }
  };
}

// src/guard.ts
import { execFileSync } from "node:child_process";

// node_modules/botlens/dist/chunk-G3KCNPD4.js
import { createHash } from "crypto";
import { mkdirSync, readFileSync as readFileSync2, statSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createReadStream } from "fs";
import { readFile } from "fs/promises";
import { createGunzip } from "zlib";
var PURPOSE_LABEL = {
  training: "training",
  search: "AI search",
  user: "user fetch",
  other: "other AI"
};
var GOOGLE_RDNS = ["googlebot.com", "google.com", "googleusercontent.com"];
var BOTS = [
  { name: "GPTBot", operator: "OpenAI", purpose: "training", verify: { ranges: ["https://openai.com/gptbot.json"] } },
  { name: "OAI-SearchBot", operator: "OpenAI", purpose: "search", verify: { ranges: ["https://openai.com/searchbot.json"] }, note: "powers ChatGPT search" },
  { name: "ChatGPT-User", operator: "OpenAI", purpose: "user", verify: { ranges: ["https://openai.com/chatgpt-user.json"] } },
  { name: "ClaudeBot", operator: "Anthropic", purpose: "training" },
  { name: "Claude-SearchBot", operator: "Anthropic", purpose: "search", note: "powers Claude's web search" },
  { name: "Claude-User", operator: "Anthropic", purpose: "user" },
  { name: "anthropic-ai", operator: "Anthropic", purpose: "training" },
  { name: "PerplexityBot", operator: "Perplexity", purpose: "search", verify: { ranges: ["https://www.perplexity.com/perplexitybot.json"] }, note: "powers Perplexity answers" },
  { name: "Perplexity-User", operator: "Perplexity", purpose: "user", verify: { ranges: ["https://www.perplexity.com/perplexity-user.json"] } },
  { name: "Google-CloudVertexBot", operator: "Google", purpose: "other", verify: { rdns: GOOGLE_RDNS } },
  { name: "GoogleOther", operator: "Google", purpose: "other", verify: { rdns: GOOGLE_RDNS } },
  { name: "Applebot", operator: "Apple", purpose: "search", verify: { rdns: ["applebot.apple.com"] }, note: "powers Siri and Spotlight" },
  { name: "Amazonbot", operator: "Amazon", purpose: "search", note: "powers Alexa answers" },
  { name: "Bytespider", operator: "ByteDance", purpose: "training" },
  { name: "CCBot", operator: "Common Crawl", purpose: "training", note: "its dataset trains many models" },
  { name: "Meta-ExternalAgent", operator: "Meta", purpose: "training" },
  { name: "Meta-ExternalFetcher", operator: "Meta", purpose: "user" },
  { name: "FacebookBot", operator: "Meta", purpose: "training" },
  { name: "DuckAssistBot", operator: "DuckDuckGo", purpose: "search" },
  { name: "MistralAI-User", operator: "Mistral", purpose: "user" },
  { name: "cohere-training-data-crawler", operator: "Cohere", purpose: "training" },
  { name: "cohere-ai", operator: "Cohere", purpose: "other" },
  { name: "AI2Bot", operator: "Allen Institute", purpose: "training" },
  { name: "Diffbot", operator: "Diffbot", purpose: "training" },
  { name: "YouBot", operator: "You.com", purpose: "search" },
  { name: "Timpibot", operator: "Timpi", purpose: "training" },
  { name: "ImagesiftBot", operator: "Hive", purpose: "training" },
  { name: "omgili", operator: "Webz.io", purpose: "training", match: ["omgili", "webzio-extended"] }
];
var ROBOTS_ONLY = [
  { name: "Google-Extended", operator: "Google", purpose: "training", note: "opts out of Gemini training without affecting Google Search" },
  { name: "Applebot-Extended", operator: "Apple", purpose: "training", note: "opts out of Apple Intelligence training without affecting Siri and Spotlight" }
];
var MATCHERS = BOTS.flatMap((bot) => (bot.match ?? [bot.name.toLowerCase()]).map((m) => ({ m, bot }))).sort((a, b) => b.m.length - a.m.length);
function classify(userAgent) {
  const ua = userAgent.toLowerCase();
  return MATCHERS.find(({ m }) => ua.includes(m))?.bot;
}
var GENERIC_BOT = /bot|crawl|spider|slurp|fetch|scrap|preview|monitor|http-client|curl|wget|python|go-http|java\/|headless/i;
function isOtherBot(userAgent) {
  return !userAgent || GENERIC_BOT.test(userAgent);
}
var COMBINED = /^(\S+) \S+ \S+ \[([^\]]+)\] "(?:[A-Z]+ )?(\S+)(?: [^"]*)?" (\d{3}|-) (\d+|-)(?: "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)")?/;
var MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function parseClfTime(text) {
  const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?: ([+-])(\d{2})(\d{2}))?/.exec(text);
  if (!m) return void 0;
  const month = MONTHS[m[2].toLowerCase()];
  if (month === void 0) return void 0;
  const utc2 = Date.UTC(Number(m[3]), month, Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6]));
  const offset = m[7] ? (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) * 6e4 : 0;
  return utc2 - offset;
}
function parseAnyTime(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value < 1e11) return value * 1e3;
    if (value < 1e14) return value;
    if (value < 1e17) return value / 1e3;
    return value / 1e6;
  }
  if (typeof value === "string" && value) {
    if (/^\d+(\.\d+)?$/.test(value)) return parseAnyTime(Number(value));
    const clf = parseClfTime(value);
    if (clf !== void 0) return clf;
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? void 0 : parsed;
  }
  return void 0;
}
var KEYS = {
  ip: ["clientip", "client_ip", "remote_addr", "remoteaddr", "remote_ip", "ip", "client.ip", "c-ip", "clientaddress"],
  userAgent: ["useragent", "user_agent", "http_user_agent", "clientrequestuseragent", "ua", "request.headers.user-agent", "cs(user-agent)"],
  path: ["clientrequesturi", "request_uri", "requesturi", "path", "clientrequestpath", "uri", "url", "request.path", "request.url", "cs-uri-stem"],
  status: ["edgeresponsestatus", "status", "statuscode", "status_code", "response.status", "originresponsestatus", "sc-status"],
  bytes: ["edgeresponsebytes", "body_bytes_sent", "bytes_sent", "bytes", "responsesize", "response_size", "size", "response.bytes", "sc-bytes"],
  time: ["edgestarttimestamp", "timestamp", "@timestamp", "time", "time_local", "datetime", "date"],
  referrer: ["clientrequestreferer", "referer", "referrer", "http_referer", "request.headers.referer", "cs(referer)"]
};
function flatten(value, prefix, out) {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k.toLowerCase()}` : k.toLowerCase(), out);
    return;
  }
  if (!out.has(prefix)) out.set(prefix, value);
  const leaf = prefix.slice(prefix.lastIndexOf(".") + 1);
  if (!out.has(leaf)) out.set(leaf, value);
}
function pick(map, keys) {
  for (const k of keys) {
    const v = map.get(k);
    if (v !== void 0 && v !== null && v !== "") return v;
  }
  return void 0;
}
function toPath(raw) {
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      return url.pathname + url.search;
    } catch {
      return raw;
    }
  }
  return raw.startsWith("/") ? raw : `/${raw}`;
}
function parseJsonLine(line) {
  let data;
  try {
    data = JSON.parse(line);
  } catch {
    return void 0;
  }
  const map = /* @__PURE__ */ new Map();
  flatten(data, "", map);
  const rawPath = pick(map, KEYS.path);
  if (typeof rawPath !== "string") return void 0;
  const ua = pick(map, KEYS.userAgent);
  const ip = pick(map, KEYS.ip);
  const status = Number(pick(map, KEYS.status));
  const bytes = Number(pick(map, KEYS.bytes));
  const hasReferrerField = KEYS.referrer.some((k) => map.has(k));
  const referrer = pick(map, KEYS.referrer);
  return {
    referrer: hasReferrerField ? typeof referrer === "string" && referrer !== "-" ? referrer : "" : void 0,
    ip: typeof ip === "string" ? ip.split(",")[0].trim() : void 0,
    time: parseAnyTime(pick(map, KEYS.time)),
    path: toPath(rawPath),
    status: Number.isFinite(status) && status > 0 ? status : void 0,
    bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
    userAgent: Array.isArray(ua) ? ua.join(" ") : typeof ua === "string" ? ua : ""
  };
}
function parseLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return void 0;
  if (trimmed.startsWith("{")) return parseJsonLine(trimmed);
  const m = COMBINED.exec(trimmed);
  if (!m) return void 0;
  return {
    ip: m[1],
    time: parseClfTime(m[2]),
    path: toPath(m[3]),
    status: m[4] === "-" ? void 0 : Number(m[4]),
    bytes: m[5] === "-" ? 0 : Number(m[5]),
    userAgent: (m[7] ?? "").replace(/\\(.)/g, "$1"),
    referrer: m[6] === void 0 ? void 0 : m[6] === "-" ? "" : m[6].replace(/\\(.)/g, "$1")
  };
}
var AI_SOURCES = [
  { product: "ChatGPT", operator: "OpenAI", hosts: ["chatgpt.com", "chat.openai.com"], utm: ["chatgpt.com", "chatgpt"] },
  { product: "Perplexity", operator: "Perplexity", hosts: ["perplexity.ai"], utm: ["perplexity", "perplexity.ai"] },
  { product: "Claude", operator: "Anthropic", hosts: ["claude.ai"], utm: ["claude.ai", "claude"] },
  { product: "Gemini", operator: "Google", hosts: ["gemini.google.com", "bard.google.com"], utm: ["gemini"] },
  { product: "Copilot", operator: "Microsoft", hosts: ["copilot.microsoft.com", "copilot.com"], utm: ["copilot.com", "copilot"] },
  { product: "Meta AI", operator: "Meta", hosts: ["meta.ai"] },
  { product: "Le Chat", operator: "Mistral", hosts: ["chat.mistral.ai"] },
  { product: "DeepSeek", operator: "DeepSeek", hosts: ["chat.deepseek.com"] },
  { product: "Grok", operator: "xAI", hosts: ["grok.com"] },
  { product: "You.com", operator: "You.com", hosts: ["you.com"] }
];
function hostOf(referrer) {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(referrer) ? referrer : `https://${referrer}`).hostname.toLowerCase();
  } catch {
    return void 0;
  }
}
function utmSource(path) {
  const q = path.indexOf("?");
  if (q === -1) return void 0;
  return new URLSearchParams(path.slice(q + 1).split("#")[0]).get("utm_source")?.toLowerCase() ?? void 0;
}
function aiSource(referrer, path) {
  const host = referrer ? hostOf(referrer) : void 0;
  if (host) {
    const byHost = AI_SOURCES.find((s) => s.hosts.some((h) => host === h || host.endsWith(`.${h}`)));
    if (byHost) return byHost;
  }
  const utm = utmSource(path);
  return utm ? AI_SOURCES.find((s) => s.utm?.includes(utm)) : void 0;
}
function parseRobots(text) {
  const groups = [];
  let current;
  let lastWasAgent = false;
  for (const rawLine of text.replace(/^﻿/, "").split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.split("/")[0].trim().toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && current) {
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}
function rulesFor(groups, token) {
  const t = token.toLowerCase();
  const named = groups.filter((g) => g.agents.includes(t));
  return (named.length ? named : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules);
}
function toRegex(pattern) {
  const anchored = pattern.endsWith("$");
  const body = (anchored ? pattern.slice(0, -1) : pattern).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}
function isAllowed(groups, token, path) {
  let best;
  for (const rule of rulesFor(groups, token)) {
    if (!toRegex(rule.pattern).test(path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || rule.pattern.length === best.pattern.length && rule.allow) best = rule;
  }
  return best ? best.allow : true;
}
function policyFor(groups, token) {
  if (!isAllowed(groups, token, "/")) return "blocked";
  return rulesFor(groups, token).some((r) => !r.allow) ? "partial" : "allowed";
}
var list = (names) => names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
function checkRobots(groups) {
  if (!groups) return [{ level: "info", message: "No robots.txt found: every crawler, including AI training bots, may crawl everything." }];
  const findings2 = [];
  const all = [...BOTS, ...ROBOTS_ONLY];
  const policy = (b) => policyFor(groups, b.name);
  const wildcardBlocked = groups.some((g) => g.agents.includes("*")) && !isAllowed(groups, "*", "/");
  if (wildcardBlocked) findings2.push({ level: "warning", message: 'User-agent: * is disallowed from "/": this blocks every crawler without its own group, including Google and Bing.' });
  for (const bot of BOTS.filter((b) => b.purpose === "search" && policy(b) === "blocked")) {
    const trainer = all.find((b) => b.operator === bot.operator && b.purpose === "training");
    const alternative = trainer ? ` If you only want to stop AI training, block ${trainer.name} and allow ${bot.name}.` : "";
    findings2.push({ level: "warning", message: `${bot.name} is blocked${bot.note ? ` (it ${bot.note})` : ""}, so ${bot.operator}'s AI answers can't cite your pages.${alternative}` });
  }
  const training = all.filter((b) => b.purpose === "training");
  const blocked = training.filter((b) => policy(b) === "blocked").map((b) => b.name);
  const open = BOTS.filter((b) => b.purpose === "training" && policy(b) !== "blocked").map((b) => b.name);
  if (blocked.length && open.length) {
    findings2.push({ level: "warning", message: `Inconsistent training policy: ${list(blocked)} ${blocked.length === 1 ? "is" : "are"} blocked, but ${list(open)} can still collect training data.` });
  }
  for (const bot of ROBOTS_ONLY) {
    if (blocked.length && policy(bot) !== "blocked") {
      findings2.push({ level: "info", message: `Add "User-agent: ${bot.name}" / "Disallow: /" \u2014 it ${bot.note}.` });
    }
  }
  return findings2;
}
function analyzeRobots(text) {
  const groups = text === void 0 ? void 0 : parseRobots(text);
  const bots = [...BOTS.map((b) => ({ b, robotsOnly: false })), ...ROBOTS_ONLY.map((b) => ({ b, robotsOnly: true }))].map(({ b, robotsOnly }) => ({
    name: b.name,
    operator: b.operator,
    purpose: b.purpose,
    policy: groups ? policyFor(groups, b.name) : "allowed",
    robotsOnly
  }));
  const purposes = {};
  for (const purpose of ["training", "search", "user", "other"]) {
    const seen = new Set(bots.filter((b) => b.purpose === purpose).map((b) => b.policy));
    purposes[purpose] = seen.size === 1 ? [...seen][0] : seen.has("blocked") || seen.has("partial") ? "mixed" : "allowed";
  }
  return { found: groups !== void 0, bots, purposes, findings: checkRobots(groups) };
}
function parseV4(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
    value = value << 8n | BigInt(Number(part));
  }
  return value;
}
function parseV6(raw) {
  let ip = raw.toLowerCase().replace(/%.*$/, "");
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (v4) {
    const n = parseV4(v4[1]);
    if (n === null) return null;
    ip = `${ip.slice(0, v4.index)}${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    value = value << 16n | BigInt(parseInt(g, 16));
  }
  return value;
}
function parseIp(ip) {
  const trimmed = ip.trim().replace(/^\[|\]$/g, "");
  const v4 = parseV4(trimmed);
  if (v4 !== null) return { v6: false, value: v4 };
  const v6 = trimmed.includes(":") ? parseV6(trimmed) : null;
  if (v6 === null) return null;
  if (v6 >> 32n === 0xffffn) return { v6: false, value: v6 & 0xffffffffn };
  return { v6: true, value: v6 };
}
function parseCidr(cidr) {
  const [addr = "", bitsText] = cidr.trim().split("/");
  const ip = parseIp(addr);
  if (!ip) return null;
  const max = ip.v6 ? 128 : 32;
  const bits = bitsText === void 0 ? max : Number(bitsText);
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null;
  const shift = BigInt(max - bits);
  return { v6: ip.v6, base: ip.value >> shift << shift, bits };
}
function inRanges(ip, ranges) {
  const parsed = parseIp(ip);
  if (!parsed) return false;
  return ranges.some((r) => {
    if (r.v6 !== parsed.v6) return false;
    const shift = BigInt((r.v6 ? 128 : 32) - r.bits);
    return parsed.value >> shift << shift === r.base;
  });
}
var DAY = 864e5;
async function defaultResolver() {
  const dns = await import("dns/promises");
  return {
    reverse: (ip) => dns.reverse(ip),
    lookup: async (host) => (await dns.lookup(host, { all: true })).map((r) => r.address)
  };
}
function cidrsFromJson(data) {
  const out = [];
  const walk2 = (v) => {
    if (typeof v === "string") {
      if (v.includes("/")) {
        const c = parseCidr(v);
        if (c) out.push(c);
      }
    } else if (Array.isArray(v)) v.forEach(walk2);
    else if (v && typeof v === "object") Object.values(v).forEach(walk2);
  };
  walk2(data);
  return out;
}
async function loadRanges(url, options) {
  const cacheDir = options.cacheDir === void 0 ? join(tmpdir(), "botlens-cache") : options.cacheDir;
  const cacheFile = cacheDir ? join(cacheDir, `${createHash("sha1").update(url).digest("hex")}.json`) : void 0;
  if (cacheFile) {
    try {
      if (Date.now() - statSync(cacheFile).mtimeMs < DAY) return cidrsFromJson(JSON.parse(readFileSync2(cacheFile, "utf8")));
    } catch {
    }
  }
  try {
    const res = await (options.fetch ?? fetch)(url, { headers: { "user-agent": "botlens" }, signal: AbortSignal.timeout(15e3) });
    if (!res.ok) return void 0;
    const text = await res.text();
    const ranges = cidrsFromJson(JSON.parse(text));
    if (!ranges.length) return void 0;
    if (cacheFile && cacheDir) {
      try {
        mkdirSync(cacheDir, { recursive: true });
        writeFileSync(cacheFile, text);
      } catch {
      }
    }
    return ranges;
  } catch {
    return void 0;
  }
}
async function verifyDns(ip, suffixes, resolver) {
  let hosts;
  try {
    hosts = await resolver.reverse(ip);
  } catch (error) {
    return error.code === "ENOTFOUND" ? "spoofed" : "unverified";
  }
  const host = hosts.map((h) => h.toLowerCase().replace(/\.$/, "")).find((h) => suffixes.some((s) => h === s || h.endsWith(`.${s}`)));
  if (!host) return "spoofed";
  try {
    return (await resolver.lookup(host)).includes(ip) ? "verified" : "spoofed";
  } catch {
    return "unverified";
  }
}
async function verifyBot(bot, ips, options = {}) {
  const result = /* @__PURE__ */ new Map();
  const method = bot.verify;
  if (!method) return result;
  if (method.ranges?.length) {
    const lists = await Promise.all(method.ranges.map((url) => loadRanges(url, options)));
    if (lists.every((l) => l === void 0)) return result;
    const ranges = lists.flatMap((l) => l ?? []);
    for (const ip of ips.keys()) result.set(ip, inRanges(ip, ranges) ? "verified" : "spoofed");
    return result;
  }
  if (method.rdns?.length) {
    const resolver = options.resolver ?? await defaultResolver();
    const busiest = [...ips.entries()].sort((a, b) => b[1] - a[1]).slice(0, options.maxDnsLookups ?? 200).map(([ip]) => ip);
    const queue = [...busiest];
    const workers = Array.from({ length: Math.min(10, queue.length) }, async () => {
      while (queue.length) {
        const ip = queue.shift();
        result.set(ip, await verifyDns(ip, method.rdns, resolver));
      }
    });
    await Promise.all(workers);
  }
  return result;
}
var DAY2 = 864e5;
var MAX_TRACKED = 5e4;
var change = (current, previous) => previous > 0 ? (current - previous) / previous : null;
function windowSum(daily, fromDay, toDay) {
  let sum = 0;
  for (const [d, n] of daily) if (d > fromDay && d <= toDay) sum += n;
  return sum;
}
function section(path) {
  const clean = path.split(/[?#]/)[0];
  const seg = clean.split("/")[1];
  return seg ? `/${seg}/` : "/";
}
function bump(map, key, by = 1, limit = MAX_TRACKED) {
  const cur = map.get(key);
  if (cur !== void 0) map.set(key, cur + by);
  else if (map.size < limit) map.set(key, by);
}
async function* readLines(file, stdin) {
  let stream = file === "-" ? stdin ?? process.stdin : createReadStream(file);
  if (file.endsWith(".gz")) stream = stream.pipe(createGunzip());
  let buffer = "";
  for await (const chunk of stream) {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let start = 0;
    let nl;
    while ((nl = buffer.indexOf("\n", start)) !== -1) {
      yield buffer.slice(start, nl);
      start = nl + 1;
    }
    buffer = buffer.slice(start);
  }
  if (buffer) yield buffer;
}
async function loadRobots(source, fetchImpl) {
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    if (url.pathname === "/" || url.pathname === "") url.pathname = "/robots.txt";
    const res = await fetchImpl(url, { headers: { "user-agent": "botlens" }, signal: AbortSignal.timeout(15e3) });
    if (res.status === 404) return void 0;
    if (!res.ok) throw new Error(`Could not fetch ${url}: HTTP ${res.status}`);
    return parseRobots(await res.text());
  }
  try {
    return parseRobots(await readFile(source, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`robots.txt not found: ${source}`);
    throw error;
  }
}
var fmtCount = (n) => n.toLocaleString("en-US");
async function analyze(options) {
  if (!options.files.length) throw new Error("Give at least one log file, or - for standard input");
  const fetchImpl = options.fetch ?? fetch;
  const groups = options.robots ? await loadRobots(options.robots, fetchImpl) : void 0;
  const accs = /* @__PURE__ */ new Map();
  const referralAccs = /* @__PURE__ */ new Map();
  const sections = /* @__PURE__ */ new Map();
  const report = {
    files: options.files,
    lines: 0,
    unparsed: 0,
    requests: 0,
    bytes: 0,
    ai: { requests: 0, bytes: 0 },
    otherBots: { requests: 0, bytes: 0 },
    bots: [],
    sections: [],
    verified: Boolean(options.verify),
    referrals: [],
    operators: [],
    hasReferrers: false,
    findings: []
  };
  for (const file of options.files) {
    for await (const line of readLines(file, options.stdin)) {
      if (!line.trim()) continue;
      report.lines++;
      const entry = parseLine(line);
      if (!entry) {
        report.unparsed++;
        continue;
      }
      if (options.since !== void 0 && entry.time !== void 0 && entry.time < options.since) continue;
      report.requests++;
      report.bytes += entry.bytes;
      if (entry.time !== void 0) {
        report.from = report.from === void 0 ? entry.time : Math.min(report.from, entry.time);
        report.to = report.to === void 0 ? entry.time : Math.max(report.to, entry.time);
      }
      if (entry.referrer !== void 0) report.hasReferrers = true;
      const bot = classify(entry.userAgent);
      if (!bot) {
        if (isOtherBot(entry.userAgent)) {
          report.otherBots.requests++;
          report.otherBots.bytes += entry.bytes;
          continue;
        }
        const source = aiSource(entry.referrer, entry.path);
        if (source) {
          let r = referralAccs.get(source.product);
          if (!r) {
            r = { source, visits: 0, pages: /* @__PURE__ */ new Map(), daily: /* @__PURE__ */ new Map() };
            referralAccs.set(source.product, r);
          }
          r.visits++;
          bump(r.pages, entry.path.split("?")[0]);
          if (entry.time !== void 0) bump(r.daily, Math.floor(entry.time / DAY2));
        }
        continue;
      }
      report.ai.requests++;
      report.ai.bytes += entry.bytes;
      let acc = accs.get(bot.name);
      if (!acc) {
        acc = { bot, requests: 0, bytes: 0, clientErrors: 0, serverErrors: 0, paths: /* @__PURE__ */ new Map(), ips: /* @__PURE__ */ new Map(), disallowCandidates: /* @__PURE__ */ new Map(), daily: /* @__PURE__ */ new Map() };
        accs.set(bot.name, acc);
      }
      acc.requests++;
      acc.bytes += entry.bytes;
      if (entry.status !== void 0 && entry.status >= 400 && entry.status < 500) acc.clientErrors++;
      if (entry.status !== void 0 && entry.status >= 500) acc.serverErrors++;
      bump(acc.paths, entry.path);
      if (entry.ip) bump(acc.ips, entry.ip);
      if (entry.time !== void 0) {
        acc.first = acc.first === void 0 ? entry.time : Math.min(acc.first, entry.time);
        acc.last = acc.last === void 0 ? entry.time : Math.max(acc.last, entry.time);
        bump(acc.daily, Math.floor(entry.time / DAY2));
      }
      if (groups && entry.ip && !isAllowed(groups, bot.name, entry.path)) {
        let byPath = acc.disallowCandidates.get(entry.ip);
        if (!byPath) {
          byPath = /* @__PURE__ */ new Map();
          acc.disallowCandidates.set(entry.ip, byPath);
        }
        bump(byPath, entry.path, 1, 1e3);
      }
      const s = sections.get(section(entry.path)) ?? { requests: 0, bytes: 0 };
      s.requests++;
      s.bytes += entry.bytes;
      sections.set(section(entry.path), s);
    }
  }
  for (const acc of accs.values()) {
    const statuses = options.verify ? await verifyBot(acc.bot, acc.ips, options) : /* @__PURE__ */ new Map();
    const verification = { verified: 0, spoofed: 0, unverified: 0, unchecked: 0 };
    let attributed = 0;
    for (const [ip, count] of acc.ips) {
      const status = statuses.get(ip);
      if (status) verification[status] += count;
      else verification.unchecked += count;
      attributed += count;
    }
    verification.unchecked += acc.requests - attributed;
    let disallowed;
    if (groups) {
      disallowed = 0;
      for (const [ip, byPath] of acc.disallowCandidates) {
        if (statuses.get(ip) === "spoofed") continue;
        for (const n of byPath.values()) disallowed += n;
      }
    }
    report.bots.push({
      name: acc.bot.name,
      operator: acc.bot.operator,
      purpose: acc.bot.purpose,
      requests: acc.requests,
      bytes: acc.bytes,
      clientErrors: acc.clientErrors,
      serverErrors: acc.serverErrors,
      uniquePaths: acc.paths.size,
      uniqueIps: acc.ips.size,
      topPaths: [...acc.paths].sort((a, b) => b[1] - a[1]).slice(0, options.top ?? 5).map(([path, requests]) => ({ path, requests })),
      first: acc.first,
      last: acc.last,
      verification,
      policy: groups ? policyFor(groups, acc.bot.name) : void 0,
      disallowedRequests: disallowed
    });
  }
  report.bots.sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name));
  const aiBytes = report.ai.bytes || 1;
  report.sections = [...sections].map(([name, s]) => ({ section: name, requests: s.requests, bytes: s.bytes, share: report.ai.bytes ? s.bytes / aiBytes : 0 })).sort((a, b) => b.bytes - a.bytes || b.requests - a.requests).slice(0, options.top ?? 5);
  report.referrals = [...referralAccs.values()].map((r) => ({
    product: r.source.product,
    operator: r.source.operator,
    visits: r.visits,
    topPages: [...r.pages].sort((a, b) => b[1] - a[1]).slice(0, options.top ?? 5).map(([path, visits]) => ({ path, visits }))
  })).sort((a, b) => b.visits - a.visits || a.product.localeCompare(b.product));
  const ops = /* @__PURE__ */ new Map();
  const op = (name) => {
    let o = ops.get(name);
    if (!o) {
      o = { crawled: 0, visits: 0, products: /* @__PURE__ */ new Set() };
      ops.set(name, o);
    }
    return o;
  };
  for (const b of report.bots) op(b.operator).crawled += b.requests - b.verification.spoofed;
  for (const r of report.referrals) {
    const o = op(r.operator);
    o.visits += r.visits;
    o.products.add(r.product);
  }
  report.operators = [...ops].map(([operator, o]) => ({ operator, crawled: o.crawled, visits: o.visits, crawlsPerVisit: o.visits ? o.crawled / o.visits : null, products: [...o.products] })).sort((a, b) => b.crawled - a.crawled || b.visits - a.visits || a.operator.localeCompare(b.operator));
  if (options.compareDays && report.to !== void 0) {
    const days = options.compareDays;
    const anchorDay = Math.floor(report.to / DAY2);
    const curFrom = anchorDay - days;
    const prevFrom = anchorDay - 2 * days;
    report.compare = {
      days,
      current: { from: (curFrom + 1) * DAY2, to: (anchorDay + 1) * DAY2 - 1 },
      previous: { from: (prevFrom + 1) * DAY2, to: (curFrom + 1) * DAY2 - 1 },
      bots: [...accs.values()].map((a) => {
        const current = windowSum(a.daily, curFrom, anchorDay);
        const previous = windowSum(a.daily, prevFrom, curFrom);
        return { name: a.bot.name, current, previous, change: change(current, previous) };
      }).sort((x, y) => y.current - x.current),
      referrals: [...referralAccs.values()].map((r) => {
        const current = windowSum(r.daily, curFrom, anchorDay);
        const previous = windowSum(r.daily, prevFrom, curFrom);
        return { product: r.source.product, current, previous, change: change(current, previous) };
      }).sort((x, y) => y.current - x.current)
    };
  }
  if (options.robots) {
    report.robots = {
      source: options.robots,
      found: Boolean(groups),
      policies: BOTS.map((b) => ({ name: b.name, purpose: b.purpose, policy: groups ? policyFor(groups, b.name) : "allowed" }))
    };
  }
  report.findings = findings(report, options.robots ? groups ?? void 0 : null);
  return report;
}
function findings(report, groups) {
  const out = [];
  if (report.requests === 0) {
    out.push({ level: "warning", message: report.lines ? "No lines could be read as access-log entries. Supported: Nginx/Apache combined or common format, and JSON lines." : "The log is empty." });
    return out;
  }
  if (report.ai.requests === 0) out.push({ level: "info", message: "No AI crawlers found in these logs." });
  for (const bot of report.bots) {
    if (bot.verification.spoofed > 0) {
      out.push({ level: "warning", message: `${fmtCount(bot.verification.spoofed)} request(s) claimed to be ${bot.name} but came from IPs ${bot.operator} doesn't use: fake ${bot.name} traffic (likely scrapers).` });
    }
    const errorRate = bot.requests ? bot.clientErrors / bot.requests : 0;
    if (bot.requests >= 50 && errorRate >= 0.2) {
      out.push({ level: "info", message: `${bot.name} gets 4xx responses on ${Math.round(errorRate * 100)}% of its requests: broken links or blocked pages it keeps retrying.` });
    }
    if (bot.disallowedRequests) {
      out.push({ level: "warning", message: `${bot.name} made ${fmtCount(bot.disallowedRequests)} request(s) to paths your robots.txt disallows for it (if robots.txt changed during this period, some may predate the rule).` });
    }
  }
  const withVisits = report.operators.filter((o) => o.visits > 0 && o.crawled > 0);
  const best = [...withVisits].sort((a, b) => a.crawlsPerVisit - b.crawlsPerVisit)[0];
  if (best && withVisits.length > 1) {
    out.push({ level: "info", message: `${best.operator} sends the most traffic back: ${fmtCount(best.visits)} visitor(s) from ${fmtCount(best.crawled)} crawls (1 visit per ${Math.max(1, Math.round(best.crawlsPerVisit))} crawls).` });
  }
  for (const o of report.operators) {
    if (o.crawled >= 100 && o.visits === 0) {
      out.push({ level: "info", message: `${o.operator} crawled ${fmtCount(o.crawled)} times and sent no visitors: a candidate to block if you don't benefit from it.` });
    }
  }
  if (!report.hasReferrers) {
    out.push({ level: "info", message: "These logs have no referrer field, so visits from AI answers can only be counted through utm_source tags. Use the combined log format to see them all." });
  }
  for (const b of report.compare?.bots ?? []) {
    if (b.change !== null && b.current >= 50 && Math.abs(b.change) >= 0.5) {
      out.push({ level: "info", message: `${b.name} crawled ${Math.round(Math.abs(b.change) * 100)}% ${b.change > 0 ? "more" : "less"} in the last ${report.compare.days} days than in the ${report.compare.days} before.` });
    }
  }
  const top = report.sections[0];
  if (top && report.ai.bytes > 0 && top.share >= 0.3 && top.section !== "/") {
    out.push({ level: "info", message: `AI crawlers spend ${Math.round(top.share * 100)}% of their bandwidth on ${top.section}: block or rate-limit it if those pages don't need to be in AI answers.` });
  }
  if (groups !== null) out.push(...checkRobots(groups));
  if (!report.verified && report.bots.some((b) => BOTS.find((x) => x.name === b.name)?.verify)) {
    out.push({ level: "info", message: "Run with --verify to check these requests against each operator's official IP ranges and catch fake bots." });
  }
  return out;
}
var num = (n) => n.toLocaleString("en-US");
var pct = (part, whole) => whole ? `${(part / whole * 100).toFixed(1)}%` : "0%";
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}
var day = (ms) => ms === void 0 ? "" : new Date(ms).toISOString().slice(0, 10);
function verifiedCell(b, verified) {
  const v = b.verification;
  if (!verified) return "\u2013";
  const checked = v.verified + v.spoofed;
  if (!checked) return "can't verify";
  const parts = [`\u2713 ${pct(v.verified, checked)}`];
  if (v.spoofed) parts.push(`\u2717 ${num(v.spoofed)} fake`);
  return parts.join(" ");
}
function changeCell(report, name) {
  const c = report.compare?.bots.find((b) => b.name === name);
  if (!c) return "\u2013";
  if (c.change === null) return c.current > 0 ? "new" : "\u2013";
  const p = Math.round(c.change * 100);
  return `${p > 0 ? "+" : ""}${p}%`;
}
function botTable(report) {
  const head = ["Bot", "Operator", "Purpose", "Requests", "Bandwidth", "Errors", "Verified"];
  const right = /* @__PURE__ */ new Set([3, 4, 5]);
  if (report.compare) {
    right.add(head.length);
    head.push(`vs prev ${report.compare.days}d`);
  }
  if (report.robots) head.push("robots.txt");
  const rows = report.bots.map((b) => [
    b.name,
    b.operator,
    PURPOSE_LABEL[b.purpose],
    num(b.requests),
    formatBytes(b.bytes),
    pct(b.clientErrors + b.serverErrors, b.requests),
    verifiedCell(b, report.verified),
    ...report.compare ? [changeCell(report, b.name)] : [],
    ...report.robots ? [b.policy ?? ""] : []
  ]);
  return { head, rows, right };
}
function returnTable(report) {
  return {
    head: ["Operator", "AI crawls", "Visitors sent", "Crawls per visit"],
    right: /* @__PURE__ */ new Set([1, 2, 3]),
    rows: report.operators.map((o) => [
      o.operator,
      num(o.crawled),
      num(o.visits),
      o.crawlsPerVisit === null ? o.crawled ? "no visits" : "\u2013" : o.crawled ? num(Math.max(1, Math.round(o.crawlsPerVisit))) : "\u2013"
    ])
  };
}
var showReturn = (report) => report.operators.length > 0 && (report.hasReferrers || report.referrals.length > 0);
function align(t) {
  const all = [t.head, ...t.rows];
  const widths = t.head.map((_, c) => Math.max(...all.map((r) => [...r[c] ?? ""].length)));
  return all.map((r) => r.map((cell, c) => t.right.has(c) ? cell.padStart(widths[c]) : cell.padEnd(widths[c])).join("  ").trimEnd());
}
function summary(report) {
  const range = report.from !== void 0 ? ` \xB7 ${day(report.from)} \u2192 ${day(report.to)}` : "";
  return `${num(report.lines)} lines${range}`;
}
var sources = (report) => report.referrals.map((r) => `${r.product} ${num(r.visits)}`).join(" \xB7 ");
function terminal(report, color) {
  const paint = (code) => (t) => color ? `\x1B[${code}m${t}\x1B[0m` : t;
  const bold = paint(1);
  const dim = paint(2);
  const yellow = paint(33);
  const out = [];
  const section2 = (title, t) => {
    const [head, ...body] = align(t);
    out.push("", bold(title), `  ${dim(head)}`, ...body.map((l) => `  ${l}`));
  };
  out.push(`${bold("botlens")} ${dim("\xB7")} ${summary(report)}`, "");
  out.push(`AI crawlers: ${bold(num(report.ai.requests))} requests (${pct(report.ai.requests, report.requests)}) \xB7 ${bold(formatBytes(report.ai.bytes))} (${pct(report.ai.bytes, report.bytes)} of bandwidth)`);
  if (report.bots.length) section2("Crawlers", botTable(report));
  if (showReturn(report)) {
    section2("Traffic sent back", returnTable(report));
    if (report.referrals.length) out.push(dim(`  Visits from: ${sources(report)}`));
  }
  if (report.sections.length && report.ai.requests) {
    section2("Most-crawled sections", {
      head: ["Section", "Requests", "Bandwidth", "Share"],
      right: /* @__PURE__ */ new Set([1, 2, 3]),
      rows: report.sections.map((s) => [s.section, num(s.requests), formatBytes(s.bytes), pct(s.bytes, report.ai.bytes || 1)])
    });
  }
  if (report.findings.length) {
    out.push("", bold("Findings"));
    for (const f of report.findings) out.push(`  ${f.level === "warning" ? yellow("\u26A0") : dim("\u2022")} ${f.message}`);
  }
  if (report.unparsed) out.push("", dim(`${num(report.unparsed)} line(s) weren't access-log entries and were skipped.`));
  return out.join("\n");
}
var mdCell = (t) => t.replace(/\|/g, "\\|");
function mdTable(t) {
  return [`| ${t.head.map(mdCell).join(" | ")} |`, `|${t.head.map((_, i) => t.right.has(i) ? "---:" : "---").join("|")}|`, ...t.rows.map((r) => `| ${r.map(mdCell).join(" | ")} |`)];
}
function markdown(report) {
  const out = ["## botlens: AI crawler report", "", summary(report), ""];
  out.push(`**AI crawlers:** ${num(report.ai.requests)} requests (${pct(report.ai.requests, report.requests)}) \xB7 ${formatBytes(report.ai.bytes)} (${pct(report.ai.bytes, report.bytes)} of bandwidth)`);
  if (report.bots.length) out.push("", "### Crawlers", "", ...mdTable(botTable(report)));
  if (showReturn(report)) {
    out.push("", "### Traffic sent back", "", ...mdTable(returnTable(report)));
    if (report.referrals.length) out.push("", `Visits from: ${sources(report)}`);
  }
  if (report.sections.length && report.ai.requests) {
    out.push("", "### Most-crawled sections", "", "| Section | Requests | Bandwidth | Share |", "|---|---:|---:|---:|");
    for (const s of report.sections) out.push(`| \`${mdCell(s.section)}\` | ${num(s.requests)} | ${formatBytes(s.bytes)} | ${pct(s.bytes, report.ai.bytes || 1)} |`);
  }
  if (report.findings.length) out.push("", "### Findings", "", ...report.findings.map((f) => `- ${f.level === "warning" ? "\u26A0\uFE0F " : ""}${f.message}`));
  return out.join("\n");
}
var csvCell = (v) => {
  const s = v === void 0 ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
function csv(report) {
  const head = ["bot", "operator", "purpose", "requests", "bytes", "client_errors", "server_errors", "unique_paths", "unique_ips", "verified", "fake", "unverified", "unchecked", "robots_policy", "disallowed_requests", "first_seen", "last_seen"];
  if (report.compare) head.push(`previous_${report.compare.days}d`, `last_${report.compare.days}d`);
  const lines = [head.join(",")];
  for (const b of report.bots) {
    const c = report.compare?.bots.find((x) => x.name === b.name);
    const row = [b.name, b.operator, b.purpose, b.requests, b.bytes, b.clientErrors, b.serverErrors, b.uniquePaths, b.uniqueIps, b.verification.verified, b.verification.spoofed, b.verification.unverified, b.verification.unchecked, b.policy, b.disallowedRequests, b.first === void 0 ? void 0 : new Date(b.first).toISOString(), b.last === void 0 ? void 0 : new Date(b.last).toISOString()];
    if (report.compare) row.push(c?.previous ?? 0, c?.current ?? 0);
    lines.push(row.map(csvCell).join(","));
  }
  return lines.join("\n");
}
function formatReport(report, format = "terminal", color = false) {
  if (format === "json") return JSON.stringify(report, null, 2);
  if (format === "csv") return csv(report);
  return format === "markdown" ? markdown(report) : terminal(report, color);
}

// src/robots.ts
var PURPOSES = ["training", "search", "user", "other"];
function diffRobots(beforeText, afterText) {
  return diffAnalyses(analyzeRobots(beforeText), analyzeRobots(afterText));
}
function diffAnalyses(before, after) {
  const old = new Map(before.bots.map((b) => [b.name, b.policy]));
  const changes = after.bots.filter((b) => old.has(b.name) && old.get(b.name) !== b.policy).map((b) => ({ bot: b.name, operator: b.operator, purpose: b.purpose, before: old.get(b.name), after: b.policy }));
  return { before, after, changes, newlyBlockedSearch: changes.filter((c) => c.purpose === "search" && c.after === "blocked") };
}
var ICON = { allowed: "\u2705 allowed", partial: "\u{1F7E1} partial", blocked: "\u{1F6AB} blocked", mixed: "\u{1F7E1} mixed" };
var policyCell = (p) => ICON[p];
var PURPOSE_TITLE = { training: "Training", search: "AI search", user: "User fetch", other: "Other AI" };
var PURPOSE_HINT = {
  training: "collect data to train models",
  search: "cite your pages in AI answers and send visitors",
  user: "fetch a page when someone asks an assistant",
  other: "other AI uses"
};
function purposeTable(after, before) {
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
    })
  ];
}
function changesTable(changes) {
  return [
    "| Bot | Operator | Purpose | Before | After |",
    "|---|---|---|---|---|",
    ...changes.map((c) => `| ${c.bot} | ${c.operator} | ${PURPOSE_LABEL[c.purpose]} | ${policyCell(c.before)} | ${policyCell(c.after)} |`)
  ];
}
var findingLines = (findings2) => findings2.length ? findings2.map((f) => `- ${f.level === "warning" ? "\u26A0\uFE0F " : ""}${f.message}`) : ["- \u2705 No problems found in the AI crawler policy."];
var list2 = (names) => names.length <= 6 ? names.join(", ") : `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`;
function headline(diff) {
  const out = [];
  const by = (pred) => diff.changes.filter(pred).map((c) => c.bot);
  const blocked = by((c) => c.after === "blocked");
  const opened = by((c) => c.before === "blocked" && c.after !== "blocked");
  const lifted = by((c) => c.before === "partial" && c.after === "allowed");
  const partial = by((c) => c.before === "allowed" && c.after === "partial");
  if (blocked.length) out.push(`\u{1F6AB} **Newly blocked:** ${list2(blocked)}`);
  if (opened.length) out.push(`\u2705 **Newly allowed:** ${list2(opened)}`);
  if (partial.length) out.push(`\u{1F7E1} **Now partly restricted:** ${list2(partial)}`);
  if (lifted.length) out.push(`\u{1F7E2} **Fewer restrictions:** ${list2(lifted)}`);
  return out;
}
function searchBlockedNote(blocked) {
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
    "> To stop AI training only, block the training crawlers (GPTBot, ClaudeBot, CCBot, Google-Extended\u2026) and leave the search ones allowed."
  ].join("\n");
}

// src/guard.ts
var GUARD_MARKER = "<!-- botlens-action:robots-guard -->";
var STATIC_PATHS = ["robots.txt", "public/robots.txt", "static/robots.txt", "src/robots.txt", "app/robots.txt"];
var DYNAMIC_PATHS = ["app/robots.ts", "app/robots.js", "src/app/robots.ts", "src/app/robots.js"];
var isDynamic = (path) => !/\.txt$/i.test(path);
var normalize = (path) => path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
var lf = (text) => text === void 0 ? void 0 : text.replace(/\r\n/g, "\n");
var short = (sha2) => sha2.slice(0, 7);
var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}
function tryGit(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return void 0;
  }
}
var hasCommit = (cwd, sha2) => tryGit(cwd, ["cat-file", "-e", `${sha2}^{commit}`]) !== void 0;
function ensureCommit(ctx, sha2) {
  if (hasCommit(ctx.workspace, sha2)) return;
  ctx.io.log(`Base commit ${short(sha2)} isn't in the checkout. Fetching it\u2026`);
  tryGit(ctx.workspace, ["fetch", "--no-tags", "--depth=1", "origin", sha2]);
  if (!hasCommit(ctx.workspace, sha2)) {
    throw new ActionError(`Couldn't read the base commit ${short(sha2)}. Use actions/checkout with "fetch-depth: 0" before botlens-action.`);
  }
}
function blobs(cwd, rev, paths) {
  const out = /* @__PURE__ */ new Map();
  for (const entry of git(cwd, ["ls-tree", "-r", "-z", rev, "--", ...paths]).split("\0")) {
    const m = /^\d+ blob ([0-9a-f]+)\t(.+)$/.exec(entry);
    if (m) out.set(m[2], m[1]);
  }
  return out;
}
var showFile = (cwd, rev, path) => lf(tryGit(cwd, ["show", `${rev}:${path}`]));
function renderFile(file) {
  const label = file.dynamic ? "generated at runtime" : file.status === "added" ? "new file" : file.status;
  const out = [`### \`${file.path}\` (${label})`, ""];
  if (file.dynamic) {
    out.push(
      "This file builds robots.txt when the site runs, so its rules can't be checked from the code.",
      "",
      "Check the deployed robots.txt instead: run botlens-action with `mode: monitor` and `url: https://your-site.com` on a schedule or after each deploy.",
      ""
    );
    return out;
  }
  const diff = file.diff;
  if (file.status === "deleted") out.push("robots.txt is removed: every crawler, including AI training bots, may crawl everything.", "");
  if (file.status === "added") out.push("A new robots.txt. Before it, every crawler could crawl everything.", "");
  const lines = headline(diff);
  out.push(...lines.length ? lines.flatMap((l) => [l, ""]) : ["No AI crawler's access changes.", ""]);
  out.push(...purposeTable(diff.after, diff.before), "");
  if (diff.changes.length) {
    out.push(diff.changes.length <= 12 ? "<details open>" : "<details>", `<summary><b>${plural(diff.changes.length, "AI crawler")} changed</b></summary>`, "", ...changesTable(diff.changes), "", "</details>", "");
  }
  if (file.status !== "deleted") out.push("#### botlens findings for the new robots.txt", "", ...findingLines(diff.after.findings), "");
  return out;
}
async function robotsGuard(ctx) {
  const pr = ctx.event.pull_request;
  if (!pr?.base?.sha || !pr.number) {
    throw new ActionError(`mode: robots-guard runs on pull requests, but this is a "${ctx.eventName || "unknown"}" event. Trigger it with "on: pull_request", or use mode: monitor or report.`);
  }
  if (tryGit(ctx.workspace, ["rev-parse", "--is-inside-work-tree"])?.trim() !== "true") {
    throw new ActionError(`No git checkout in ${ctx.workspace}. Add "uses: actions/checkout@v5" with "fetch-depth: 0" before botlens-action.`);
  }
  const baseSha = pr.base.sha;
  ensureCommit(ctx, baseSha);
  const headSha = tryGit(ctx.workspace, ["rev-parse", "HEAD"])?.trim() ?? "HEAD";
  const explicit = splitList(getInput(ctx.env, "path")).map(normalize);
  const paths = explicit.length ? explicit : [...STATIC_PATHS, ...DYNAMIC_PATHS];
  const baseBlobs = blobs(ctx.workspace, baseSha, paths);
  const headBlobs = blobs(ctx.workspace, headSha, paths);
  const files = [];
  const seen = [];
  for (const path of paths) {
    if (!baseBlobs.has(path) && !headBlobs.has(path)) {
      if (explicit.length) command(ctx.io, "warning", `${path} isn't in the base branch or the pull request.`);
      continue;
    }
    seen.push(path);
    if (baseBlobs.get(path) === headBlobs.get(path)) continue;
    const before = baseBlobs.has(path) ? showFile(ctx.workspace, baseSha, path) : void 0;
    const after = headBlobs.has(path) ? showFile(ctx.workspace, headSha, path) : void 0;
    if (before === after) continue;
    const status = before === void 0 ? "added" : after === void 0 ? "deleted" : "modified";
    const dynamic = isDynamic(path);
    files.push({ path, status, dynamic, diff: dynamic ? void 0 : diffRobots(before, after) });
  }
  const statics = files.filter((f) => !f.dynamic);
  const changes = statics.flatMap((f) => f.diff.changes);
  const searchBlocked = [...new Set(statics.flatMap((f) => f.diff.newlyBlockedSearch.map((c) => c.bot)))];
  const changedBots = new Set(changes.map((c) => c.bot)).size;
  const changed = changedBots > 0;
  let markdown2;
  if (!files.length) {
    const checked = seen.length ? seen.map((p) => `\`${p}\``).join(", ") : "no robots.txt in the usual places";
    markdown2 = ["## \u{1F916} botlens: robots.txt check", "", `\u2705 This pull request doesn't change robots.txt (checked: ${checked}).`, "", footer()].join("\n");
  } else {
    const verdict = searchBlocked.length ? `\u274C **This pull request blocks AI search crawlers that send you visitors.** It changes access for ${plural(changedBots, "AI crawler")}.` : changed ? `\u{1F504} **This pull request changes what ${plural(changedBots, "AI crawler")} can access.**` : statics.length ? "\u2705 **robots.txt is edited, but no AI crawler's access changes.**" : "\u{1F50D} **This pull request changes how robots.txt is generated.** botlens can't check it from the code.";
    const lines = [GUARD_MARKER, "## \u{1F916} botlens: robots.txt check", "", verdict, ""];
    if (searchBlocked.length) lines.push(searchBlockedNote(statics.flatMap((f) => f.diff.newlyBlockedSearch)), "");
    markdown2 = [...lines, ...files.flatMap(renderFile), footer(`${short(baseSha)} \u2192 ${short(headSha)}`)].join("\n");
  }
  ctx.io.log(files.length ? `robots.txt changes: ${files.map((f) => `${f.path} (${f.status})`).join(", ")}. ${plural(changedBots, "AI crawler")} changed.` : "No robots.txt changes in this pull request.");
  writeSummary(ctx.io, markdown2);
  setOutput(ctx.io, "changed", String(changed));
  setOutput(ctx.io, "search-blocked", String(searchBlocked.length > 0));
  setOutput(ctx.io, "report", markdown2);
  if (getBoolean(ctx.env, "comment", true)) {
    try {
      const gh = ctx.github();
      if (files.length) {
        const { comment, created } = await gh.upsertComment(pr.number, GUARD_MARKER, markdown2);
        ctx.io.log(`${created ? "Posted" : "Updated"} the PR comment${comment.html_url ? `: ${comment.html_url}` : ""}`);
      } else {
        const existing = await gh.findComment(pr.number, GUARD_MARKER);
        if (existing) {
          await gh.request("PATCH", `/repos/${gh.repo}/issues/comments/${existing.id}`, { body: `${GUARD_MARKER}
${markdown2}` });
          ctx.io.log("Updated the earlier PR comment: robots.txt is no longer changed.");
        }
      }
    } catch (error) {
      command(ctx.io, "warning", `Couldn't post the PR comment: ${permissionHint(error, "pull-requests: write")}`);
    }
  }
  const reasons = [];
  if (ctx.failOn.has("search-blocked") && searchBlocked.length) reasons.push(`it blocks AI search crawlers: ${searchBlocked.join(", ")}`);
  if (ctx.failOn.has("any-change") && changed) reasons.push(`it changes access for ${plural(changedBots, "AI crawler")}`);
  if (reasons.length) {
    command(ctx.io, "error", `robots.txt check failed (fail-on: ${[...ctx.failOn].join(", ")}): ${reasons.join("; ")}.`);
    return 1;
  }
  return 0;
}

// src/monitor.ts
import { createHash as createHash2 } from "node:crypto";
var PURPOSE_ALIASES = {
  training: "training",
  search: "search",
  "ai-search": "search",
  user: "user",
  "user-fetch": "user",
  other: "other",
  "other-ai": "other"
};
var PURPOSE_NAME = { training: "training", search: "AI search", user: "user fetch", other: "other AI" };
function parseExpect(value, analysis) {
  const names = new Map(analysis.bots.map((b) => [b.name.toLowerCase(), b.name]));
  const out = [];
  for (const raw of value.split(/[\n,;]/)) {
    const item = raw.trim();
    if (!item) continue;
    const m = /^([^:]+?)\s*:\s*(blocked|allowed)$/i.exec(item);
    if (!m) throw new ActionError(`Input "expect" must be a list like "training: blocked, search: allowed", got "${item}".`);
    const key = m[1].trim().toLowerCase().replace(/\s+/g, "-");
    const purpose = PURPOSE_ALIASES[key];
    const bot = names.get(m[1].trim().toLowerCase());
    if (!purpose && !bot) throw new ActionError(`Unknown purpose or bot "${m[1].trim()}" in "expect". Use training, search, user, other, or a bot name such as GPTBot.`);
    out.push({ target: purpose ?? bot, label: purpose ? `${PURPOSE_NAME[purpose]} bots` : bot, want: m[2].toLowerCase() });
  }
  return out;
}
var describeExpect = (expect) => expect.map((e) => `${e.label}: ${e.want}`).join(", ");
function violations(analysis, expect) {
  const out = [];
  for (const e of expect) {
    const bots = analysis.bots.filter((b) => b.purpose === e.target || b.name === e.target);
    const wrong = bots.filter((b) => e.want === "blocked" ? b.policy !== "blocked" : b.policy === "blocked").map((b) => b.name);
    if (!wrong.length) continue;
    const verb = e.want === "blocked" ? wrong.length === 1 ? "isn't" : "aren't" : wrong.length === 1 ? "is blocked" : "are blocked";
    out.push(`Expected ${e.label} to be ${e.want}, but ${wrong.join(", ")} ${verb}.`);
  }
  return out;
}
function robotsUrl(input) {
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new ActionError(`Input "url" must be a site or robots.txt URL such as https://example.com, got "${input}".`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ActionError(`Input "url" must use http or https, got "${input}".`);
  if (url.pathname === "/" || url.pathname === "") url.pathname = "/robots.txt";
  return url;
}
async function fetchRobots(url) {
  let res;
  try {
    res = await fetch(url, { headers: { "user-agent": "botlens-action (+https://github.com/ckgiri/botlens-action)" }, redirect: "follow", signal: AbortSignal.timeout(2e4) });
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : error instanceof Error ? error.message : String(error);
    throw new ActionError(`Couldn't fetch ${url}: ${cause}`);
  }
  if (res.status === 404 || res.status === 410) return void 0;
  if (!res.ok) throw new ActionError(`Couldn't fetch ${url}: HTTP ${res.status}. robots.txt should return 200, or 404 when there is none.`);
  return (await res.text()).replace(/\r\n/g, "\n");
}
var STATE_RE = /<!-- botlens-state:(\{.*?\}) -->/s;
function readState(body) {
  const m = body ? STATE_RE.exec(body) : null;
  if (!m) return void 0;
  try {
    const state = JSON.parse(m[1]);
    return state.v === 1 && state.policies ? state : void 0;
  } catch {
    return void 0;
  }
}
var stateComment = (state) => `<!-- botlens-state:${JSON.stringify(state).replace(/>/g, "\\u003e")} -->`;
function changesSince(previous, analysis) {
  return analysis.bots.filter((b) => previous.policies[b.name] !== void 0 && previous.policies[b.name] !== b.policy).map((b) => ({ bot: b.name, operator: b.operator, purpose: b.purpose, before: previous.policies[b.name], after: b.policy }));
}
var utc = (iso) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
var sha = (text) => createHash2("sha256").update(text ?? "\0missing").digest("hex");
async function monitorMode(ctx) {
  const input = getInput(ctx.env, "url");
  if (!input) throw new ActionError('mode: monitor needs "url": your site (https://example.com) or its robots.txt URL.');
  const url = robotsUrl(input);
  const text = await fetchRobots(url);
  const analysis = analyzeRobots(text);
  const expect = parseExpect(getInput(ctx.env, "expect"), analysis);
  const broken = violations(analysis, expect);
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const marker = `<!-- botlens-action:monitor url=${encodeURIComponent(url.href)} -->`;
  const gh = ctx.github();
  let issue;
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
  const status = !previous ? "\u{1F195} **First check.** Later runs compare with this one." : changed ? `\u26A0\uFE0F **AI crawler access changed** since the last check (${utc(previous.checkedAt)}).` : edited ? `\u270F\uFE0F robots.txt was edited since the last check (${utc(previous.checkedAt)}), but no AI crawler's access changed.` : `\u2705 No change since the last check (${utc(previous.checkedAt)}).`;
  const lines = ["## \u{1F916} botlens: robots.txt monitor", "", `Watching **${url.href}** \xB7 checked ${utc(now)}${runUrl ? ` \xB7 [run](${runUrl})` : ""}`, "", status, ""];
  if (!text) lines.push("\u26A0\uFE0F No robots.txt (HTTP 404): every crawler, including AI training bots, may crawl everything.", "");
  if (changed) {
    lines.push(...headline({ before: analysis, after: analysis, changes, newlyBlockedSearch: searchBlocked }).flatMap((l) => [l, ""]));
    if (searchBlocked.length) lines.push(searchBlockedNote(searchBlocked), "");
    lines.push("### Changes since the last check", "", ...changesTable(changes), "");
  }
  if (expect.length) {
    lines.push("### Expected policy", "", `\`${describeExpect(expect)}\``, "", ...broken.length ? broken.map((v) => `- \u274C ${v}`) : ["- \u2705 robots.txt matches the expected policy."], "");
  }
  lines.push("### Policy by purpose", "", ...purposeTable(analysis), "", "### botlens findings", "", ...findingLines(analysis.findings), "", footer());
  const markdown2 = lines.join("\n");
  writeSummary(ctx.io, markdown2);
  setOutput(ctx.io, "changed", String(changed));
  setOutput(ctx.io, "violation", String(broken.length > 0));
  setOutput(ctx.io, "search-blocked", String(searchBlocked.length > 0));
  setOutput(ctx.io, "report", markdown2);
  ctx.io.log(`${url.href}: ${!previous ? "first check" : changed ? `${changes.length} AI crawler(s) changed` : edited ? "edited, no AI crawler changed" : "no change"}; ${broken.length} expectation(s) broken.`);
  const state = { v: 1, url: url.href, checkedAt: now, found: text !== void 0, sha256: sha(text), policies: Object.fromEntries(analysis.bots.map((b) => [b.name, b.policy])), violations: broken };
  const body = `${marker}
${markdown2}

${stateComment(state)}`;
  const alert = changed || newViolations.length > 0;
  try {
    if (!issue) {
      issue = await gh.createIssue(getInput(ctx.env, "issue-title") || "botlens: robots.txt monitor", body);
      ctx.io.log(`Created tracking issue #${issue.number}${issue.html_url ? `: ${issue.html_url}` : ""}`);
    } else if (edited || alert || broken.join() !== previous?.violations.join() || !previous) {
      await gh.updateIssue(issue.number, { body, ...alert && issue.state === "closed" ? { state: "open" } : {} });
      ctx.io.log(`Updated tracking issue #${issue.number}`);
      if (alert) {
        const note = [
          `### \u26A0\uFE0F ${changed ? "AI crawler access changed" : "robots.txt breaks the expected policy"}: ${url.href}`,
          "",
          ...changed ? [...headline({ before: analysis, after: analysis, changes, newlyBlockedSearch: searchBlocked }).flatMap((l) => [l, ""]), ...changesTable(changes), ""] : [],
          ...searchBlocked.length ? [searchBlockedNote(searchBlocked), ""] : [],
          ...newViolations.map((v) => `- \u274C ${v}`),
          ...runUrl ? ["", `[Workflow run](${runUrl})`] : []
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
  const reasons = [];
  if (ctx.failOn.has("change") && changed) reasons.push(`access changed for ${changes.length} AI crawler(s)`);
  if (ctx.failOn.has("violation") && broken.length) reasons.push(broken.join(" "));
  if (reasons.length) {
    command(ctx.io, "error", `robots.txt monitor failed (fail-on: ${[...ctx.failOn].join(", ")}): ${reasons.join("; ")}`);
    return 1;
  }
  return 0;
}

// src/report.ts
import { join as join3, relative } from "node:path";

// src/glob.ts
import { existsSync, readdirSync, statSync as statSync2 } from "node:fs";
import { isAbsolute, join as join2, resolve } from "node:path";
var MAGIC = /[*?[\]{}]/;
function segmentRegex(segment) {
  let re = "";
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i];
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = segment.indexOf("}", i);
      if (end === -1) re += "\\{";
      else {
        re += `(?:${segment.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")).join("|")})`;
        i = end;
      }
    } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}
function walk(dir, parts, out) {
  if (!parts.length) {
    if (existsSync(dir) && statSync2(dir).isFile()) out.add(dir);
    return;
  }
  const [head, ...rest] = parts;
  if (head === "**") {
    walk(dir, rest, out);
    for (const entry of safeList(dir)) if (entry.isDirectory() && !entry.name.startsWith(".")) walk(join2(dir, entry.name), parts, out);
    return;
  }
  if (!MAGIC.test(head)) {
    walk(join2(dir, head), rest, out);
    return;
  }
  const re = segmentRegex(head);
  for (const entry of safeList(dir)) if (re.test(entry.name)) walk(join2(dir, entry.name), rest, out);
}
function safeList(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}
function globFiles(pattern, cwd) {
  const normalized = pattern.replace(/\\/g, "/");
  const absolute = isAbsolute(pattern) || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/");
  const parts = normalized.split("/");
  let root = absolute ? parts[0] === "" ? "/" : `${parts[0]}/` : cwd;
  let rest = absolute ? parts.slice(1) : parts;
  rest = rest.filter((p) => p !== "" && p !== ".");
  while (rest.length > 1 && !MAGIC.test(rest[0])) {
    root = join2(root, rest[0]);
    rest = rest.slice(1);
  }
  const out = /* @__PURE__ */ new Set();
  walk(resolve(root), rest, out);
  return [...out].sort();
}

// src/report.ts
var REPORT_MARKER = "<!-- botlens-action:report -->";
function parseSince(value, now) {
  const rel = /^(\d+)([dhm])$/.exec(value.trim());
  if (rel) return now - Number(rel[1]) * { d: 864e5, h: 36e5, m: 6e4 }[rel[2]];
  const date = Date.parse(value);
  if (Number.isNaN(date)) throw new ActionError(`Input "since" must look like 7d, 24h or a date (2026-11-01), got "${value}".`);
  return date;
}
function stats(report) {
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
    from: report.from === void 0 ? null : new Date(report.from).toISOString(),
    to: report.to === void 0 ? null : new Date(report.to).toISOString()
  };
}
async function reportMode(ctx) {
  const patterns = splitList(getInput(ctx.env, "logs"));
  if (!patterns.length) throw new ActionError('mode: report needs "logs": log file paths or globs, such as logs/access.log*. Download them in an earlier step.');
  const files = [...new Set(patterns.flatMap((p) => globFiles(p, ctx.workspace)))];
  if (!files.length) throw new ActionError(`No log files match ${patterns.map((p) => `"${p}"`).join(", ")} (looked in ${ctx.workspace}). Download the logs in an earlier step.`);
  const since = getInput(ctx.env, "since");
  const sinceMs = since ? parseSince(since, Date.now()) : void 0;
  const compare = getInput(ctx.env, "compare");
  let compareDays;
  if (compare) {
    const m = /^(\d+)d?$/.exec(compare);
    compareDays = m ? Number(m[1]) : NaN;
    if (!(Number.isInteger(compareDays) && compareDays > 0)) throw new ActionError(`Input "compare" must be a number of days like 7d or 30d, got "${compare}".`);
  }
  const robotsUrl2 = getInput(ctx.env, "robots-url");
  if (robotsUrl2 && !/^https?:\/\//i.test(robotsUrl2)) throw new ActionError(`Input "robots-url" must start with http:// or https://, got "${robotsUrl2}".`);
  const verify = getBoolean(ctx.env, "verify", false);
  const issue = getBoolean(ctx.env, "issue", false);
  const shown = files.map((f) => relative(ctx.workspace, f).replace(/\\/g, "/") || f);
  ctx.io.log(`Reading ${files.length} log file(s): ${shown.join(", ")}${verify ? " (verifying bots)" : ""}`);
  const report = await analyze({
    files,
    since: sinceMs,
    compareDays,
    robots: robotsUrl2 || void 0,
    verify,
    // Cache the operators' IP lists in the runner's temp folder.
    ...ctx.env.RUNNER_TEMP ? { cacheDir: join3(ctx.env.RUNNER_TEMP, "botlens-cache") } : {}
  });
  report.files = shown;
  const markdown2 = [formatReport(report, "markdown"), "", footer(`${shown.length} log file${shown.length === 1 ? "" : "s"}${verify ? " \xB7 bots verified" : ""}`)].join("\n");
  const numbers = stats(report);
  writeSummary(ctx.io, markdown2);
  setOutput(ctx.io, "report", markdown2);
  setOutput(ctx.io, "requests", String(numbers.requests));
  setOutput(ctx.io, "ai-requests", String(numbers.aiRequests));
  setOutput(ctx.io, "ai-visits", String(numbers.aiVisits));
  setOutput(ctx.io, "fake-requests", String(numbers.fakeRequests));
  setOutput(ctx.io, "stats", JSON.stringify(numbers));
  ctx.io.log(`AI crawlers: ${numbers.aiRequests} of ${numbers.requests} requests. Visits from AI products: ${numbers.aiVisits}. ${report.findings.length} finding(s).`);
  if (issue) {
    const title = getInput(ctx.env, "issue-title") || "botlens: AI crawler report";
    const body = `${REPORT_MARKER}
${markdown2}`;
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

// src/run.ts
var FAIL_ON = {
  "robots-guard": ["none", "search-blocked", "any-change"],
  monitor: ["none", "violation", "change"],
  report: ["none"]
};
function resolveMode(io) {
  const mode = getInput(io.env, "mode").toLowerCase();
  if (mode === "robots-guard" || mode === "monitor" || mode === "report") return mode;
  if (!mode) throw new ActionError('Input "mode" is required: robots-guard (pull requests), monitor (a live robots.txt) or report (server logs).');
  throw new ActionError(`Input "mode" must be robots-guard, monitor or report, got "${mode}".`);
}
async function run(io = defaultIo()) {
  try {
    const mode = resolveMode(io);
    io.log(`botlens-action: ${mode}`);
    const ctx = createContext(io, FAIL_ON[mode], mode);
    if (mode === "robots-guard") return await robotsGuard(ctx);
    if (mode === "monitor") return await monitorMode(ctx);
    return await reportMode(ctx);
  } catch (error) {
    const message = error instanceof ActionError ? error.message : error instanceof Error ? error.stack ?? error.message : String(error);
    command(io, "error", message);
    return 1;
  }
}

// src/index.ts
run().then((code) => {
  process.exitCode = code;
});
