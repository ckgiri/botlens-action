// Renders docs/pr-comment.png and docs/report.png from REAL runs of dist/index.js.
//
// 1. Runs the bundled action in a simulated Actions environment (temp git repo + pull_request
//    event for robots-guard; test/fixtures/access.log for report, with botlens's IP-range cache
//    seeded from test/fixtures/ip-ranges.json so no network is needed).
// 2. Renders the Markdown it wrote to GITHUB_STEP_SUMMARY with GitHub's own Markdown API
//    (falls back to marked if that's unavailable), styled with github-markdown-css (light).
// 3. Screenshots it at 2x in Microsoft Edge (puppeteer-core) and saves it with sharp.
//
// Usage: npm run build && node scripts/screenshots.mjs
// Override the tool locations with PUPPETEER_CORE, SHARP and EDGE_PATH.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NPM = join(ROOT, "..", "packages", "mage2devs");
const require = createRequire(import.meta.url);
const puppeteer = require(process.env.PUPPETEER_CORE ?? join(NPM, "squishfly", "node_modules", "puppeteer-core"));
const sharp = require(process.env.SHARP ?? join(NPM, "favikon", "node_modules", "sharp"));
const EDGE = process.env.EDGE_PATH ?? "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const work = mkdtempSync(join(tmpdir(), "botlens-shots-"));
const GIT = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"];
const git = (cwd, ...args) => execFileSync("git", [...GIT, ...args], { cwd, encoding: "utf8" }).trim();

/** Run dist/index.js like the runner does and return what it wrote to the job summary. */
function runAction(inputs, env) {
  const dir = mkdtempSync(join(work, "run-"));
  const summary = join(dir, "summary.md");
  const output = join(dir, "output.txt");
  writeFileSync(summary, "");
  writeFileSync(output, "");
  const vars = { ...process.env, GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "acme/site", GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: output, RUNNER_TEMP: dir, ...env };
  for (const [k, v] of Object.entries(inputs)) vars[`INPUT_${k.toUpperCase()}`] = v;
  const r = spawnSync(process.execPath, [join(ROOT, "dist", "index.js")], { env: vars, encoding: "utf8" });
  process.stdout.write(r.stdout);
  if (r.status !== 0) throw new Error(`action failed (${r.status}): ${r.stderr}`);
  return readFileSync(summary, "utf8");
}

function prComment() {
  const repo = mkdtempSync(join(work, "repo-"));
  git(repo, "init", "-q", "-b", "main");
  mkdirSync(join(repo, "public"));
  const before = "User-agent: *\nAllow: /\n\nSitemap: https://example.com/sitemap.xml\n";
  writeFileSync(join(repo, "public", "robots.txt"), before);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "base");
  const baseSha = git(repo, "rev-parse", "HEAD");
  const after = `# Block AI bots\nUser-agent: GPTBot\nUser-agent: ClaudeBot\nUser-agent: CCBot\nUser-agent: OAI-SearchBot\nUser-agent: PerplexityBot\nDisallow: /\n\n${before}`;
  writeFileSync(join(repo, "public", "robots.txt"), after);
  git(repo, "commit", "-q", "-am", "Block AI bots");
  const headSha = git(repo, "rev-parse", "HEAD");
  const event = join(work, "event.json");
  writeFileSync(event, JSON.stringify({ number: 42, pull_request: { number: 42, base: { sha: baseSha }, head: { sha: headSha } } }));
  return runAction({ mode: "robots-guard", comment: "false", "github-token": "" }, { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event, GITHUB_WORKSPACE: repo });
}

function report() {
  const ws = mkdtempSync(join(work, "ws-"));
  mkdirSync(join(ws, "logs"));
  writeFileSync(join(ws, "logs", "access.log"), readFileSync(join(ROOT, "test", "fixtures", "access.log")));
  const runnerTemp = mkdtempSync(join(work, "runner-"));
  const cache = join(runnerTemp, "botlens-cache");
  mkdirSync(cache);
  const ranges = JSON.parse(readFileSync(join(ROOT, "test", "fixtures", "ip-ranges.json"), "utf8"));
  for (const [url, data] of Object.entries(ranges)) writeFileSync(join(cache, `${createHash("sha1").update(url).digest("hex")}.json`), JSON.stringify(data));
  return runAction({ mode: "report", logs: "logs/*.log", verify: "true" }, { GITHUB_EVENT_NAME: "schedule", GITHUB_WORKSPACE: ws, RUNNER_TEMP: runnerTemp });
}

async function toHtml(markdown) {
  try {
    const res = await fetch("https://api.github.com/markdown", {
      method: "POST",
      headers: { accept: "application/vnd.github+json", "content-type": "application/json", "user-agent": "botlens-action-screenshots" },
      body: JSON.stringify({ text: markdown, mode: "gfm", context: "ckgiri/botlens-action" }),
    });
    if (res.ok) return { html: await res.text(), renderer: "GitHub Markdown API" };
    console.warn(`GitHub Markdown API: HTTP ${res.status}; falling back to marked`);
  } catch (error) {
    console.warn(`GitHub Markdown API unavailable (${error.message}); falling back to marked`);
  }
  return { html: null, renderer: "marked" };
}

const CSS = `
  body { margin: 0; padding: 24px; background: #ffffff; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; }
  .frame { width: 860px; border: 1px solid #d1d9e0; border-radius: 6px; background: #fff; }
  .head { display: flex; align-items: center; gap: 8px; padding: 8px 16px; background: #f6f8fa; border-bottom: 1px solid #d1d9e0; border-radius: 6px 6px 0 0; font-size: 14px; color: #59636e; }
  .head b { color: #1f2328; }
  .avatar { width: 20px; height: 20px; border-radius: 4px; background: #2da44e; color: #fff; display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 600; }
  .badge { border: 1px solid #d1d9e0; border-radius: 2em; padding: 0 7px; font-size: 12px; font-weight: 500; }
  .markdown-body { padding: 16px 24px 20px; font-size: 14px; }
  .markdown-body table { font-size: 13px; }
`;

async function shoot(browser, { markdown, header, out }) {
  const { html, renderer } = await toHtml(markdown);
  const page = await browser.newPage();
  await page.setViewport({ width: 908, height: 600, deviceScaleFactor: 2 });
  const body = html ?? `<div id="md"></div><script type="module">import { marked } from "https://cdn.jsdelivr.net/npm/marked@15.0.12/lib/marked.esm.js"; document.getElementById("md").innerHTML = marked.parse(${JSON.stringify(markdown)}); window.__ready = true;</script>`;
  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/github-markdown-css@5.8.1/github-markdown-light.css"><style>${CSS}</style></head>
    <body><div class="frame"><div class="head">${header}</div><div class="markdown-body">${body}</div></div>${html ? "<script>window.__ready = true</script>" : ""}</body></html>`,
    { waitUntil: "networkidle0" },
  );
  await page.waitForFunction("window.__ready === true");
  const frame = await page.$(".frame");
  const png = await frame.screenshot({ type: "png", omitBackground: false });
  mkdirSync(join(ROOT, "docs"), { recursive: true });
  await sharp(png).png({ compressionLevel: 9, palette: false }).toFile(join(ROOT, "docs", out));
  const meta = await sharp(join(ROOT, "docs", out)).metadata();
  console.log(`docs/${out}: ${meta.width}x${meta.height} (${renderer})`);
  await page.close();
}

const comment = prComment();
const reportMd = report();
writeFileSync(join(work, "pr-comment.md"), comment);
writeFileSync(join(work, "report.md"), reportMd);
console.log(`Markdown saved in ${work}`);

const browser = await puppeteer.launch({ executablePath: EDGE, headless: true, args: ["--no-first-run", "--hide-scrollbars"] });
try {
  await shoot(browser, {
    markdown: comment,
    header: `<span class="avatar">A</span><b>github-actions</b><span class="badge">bot</span> commented on pull request #42`,
    out: "pr-comment.png",
  });
  await shoot(browser, {
    markdown: reportMd,
    header: `<b>Weekly AI crawler report</b> · job summary`,
    out: "report.png",
  });
} finally {
  await browser.close();
  if (!process.argv.includes("--keep")) rmSync(work, { recursive: true, force: true });
}
