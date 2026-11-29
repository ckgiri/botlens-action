# botlens-action

**Catch robots.txt changes that hide your site from AI search, before they merge.** botlens-action comments on every pull request that changes robots.txt: which AI crawlers gain or lose access, and a warning when the ones that send you visitors (ChatGPT search, Perplexity) get blocked. It can also watch your live robots.txt and report AI bot traffic from your server logs.

[![GitHub release](https://img.shields.io/github/v/release/ckgiri/botlens-action)](https://github.com/ckgiri/botlens-action/releases)
[![botlens on npm](https://img.shields.io/npm/v/botlens.svg?label=botlens)](https://www.npmjs.com/package/botlens)
[![license](https://img.shields.io/github/license/ckgiri/botlens-action)](./LICENSE)

![PR comment](https://raw.githubusercontent.com/ckgiri/botlens-action/main/docs/pr-comment.png)

<sub>A real comment from a simulated pull request. "Block AI bots" also blocked OAI-SearchBot and PerplexityBot, which send visitors.</sub>

## Quick start

Add `.github/workflows/robots-check.yml`:

```yaml
name: robots.txt check

on:
  pull_request:
    paths:
      - "**/robots.txt"
      - "**/robots.ts"
      - "**/robots.js"

permissions:
  contents: read
  pull-requests: write

jobs:
  robots:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with:
          fetch-depth: 0
      - uses: ckgiri/botlens-action@v1
        with:
          mode: robots-guard
          fail-on: search-blocked # optional: fail the check when AI search bots get blocked
```

That's it. The next pull request that touches robots.txt gets a comment. Push again and the same comment is updated, never duplicated.

## Why

- 🤖 **"Block AI bots" usually blocks too much.** GPTBot and ClaudeBot collect training data. OAI-SearchBot and PerplexityBot are how ChatGPT search and Perplexity cite and link your pages. Block those and the visitors stop.
- 👀 **A robots.txt diff doesn't tell you which bot is affected.** Rules, wildcards and groups interact. botlens works out the real policy for 30 AI crawlers, before and after.
- 🔒 **Nothing leaves your runner.** No account, no API key. Your robots.txt and logs are read where they are.

## Three modes

| Mode | Runs on | What it does |
|---|---|---|
| `robots-guard` | `pull_request` | Compares robots.txt in the PR with the base branch, comments, can fail the check |
| `monitor` | `schedule` | Fetches your live robots.txt, tracks it in one issue, alerts on changes |
| `report` | `schedule` | Reads server logs: AI crawlers, fake bots, visitors sent back by ChatGPT and Perplexity |

### robots-guard: check pull requests

Use the [Quick start](#quick-start) workflow. botlens-action looks for `robots.txt` in the root, `public/`, `static/`, `src/` and `app/`, plus Next.js `app/robots.ts` and `src/app/robots.ts`. Point it elsewhere with `path: web/robots.txt`.

- **Changed:** the comment shows the verdict, a before/after table per purpose (training, AI search, user fetch, other), each crawler that changed, and botlens's advice for the new file.
- **Added or deleted:** compared with "no robots.txt", where everything is allowed.
- **Not changed:** no comment, just a note in the job summary. If an earlier run commented and the change was reverted, that comment is updated.
- **Generated robots (Next.js `app/robots.ts`):** can't be checked from code, so the comment says so and suggests `monitor` on the deployed site.

`fetch-depth: 0` lets botlens-action read the base branch's robots.txt. With a shallow checkout it tries to fetch the base commit itself.

`fail-on`: `none` (default), `search-blocked` (an AI search crawler becomes blocked) or `any-change` (any AI crawler's access changes).

> **Forks:** pull requests from forks get a read-only token, so the comment can't be posted. The check still runs and the report is in the job summary.

### monitor: watch your live robots.txt

Deploys, CDNs and plugins can change robots.txt without a pull request. Check it every day:

```yaml
name: robots.txt monitor

on:
  schedule:
    - cron: "17 6 * * *" # every day at 06:17 UTC
  workflow_dispatch:

permissions:
  issues: write

jobs:
  monitor:
    runs-on: ubuntu-latest
    steps:
      - uses: ckgiri/botlens-action@v1
        with:
          mode: monitor
          url: https://example.com
          expect: "training: blocked, search: allowed" # optional
          fail-on: violation # optional
```

The first run opens one issue, **botlens: robots.txt monitor**, with the current policy. Later runs compare with it. When an AI crawler's access changes, or robots.txt stops matching `expect`, the issue is updated (and reopened if closed) and gets a comment with the changes. Otherwise it's left alone.

`expect` takes purposes (`training`, `search`, `user`, `other`) or bot names (`GPTBot`), each `blocked` or `allowed`. "Blocked" means blocked from the whole site; a few disallowed paths still count as allowed.

`fail-on`: `none` (default), `violation` (doesn't match `expect`) or `change` (an AI crawler's access changed).

### report: AI bot traffic from your logs

Get your access logs in an earlier step, then:

```yaml
name: AI crawler report

on:
  schedule:
    - cron: "0 7 * * 1" # Mondays at 07:00 UTC
  workflow_dispatch:

permissions:
  issues: write # only for issue: true

jobs:
  report:
    runs-on: ubuntu-latest
    steps:
      # EXAMPLE ONLY: download your logs however your hosting allows (S3, scp, a log drain…).
      - name: Download logs (example)
        run: aws s3 cp s3://my-log-bucket/nginx/ logs/ --recursive --exclude "*" --include "access.log*"
        env:
          AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
          AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
          AWS_DEFAULT_REGION: us-east-1

      - uses: ckgiri/botlens-action@v1
        with:
          mode: report
          logs: logs/access.log*
          since: 7d
          robots-url: https://example.com
          verify: true # optional: catch fake bots
          issue: true # optional: also keep the report in one issue
```

![Report](https://raw.githubusercontent.com/ckgiri/botlens-action/main/docs/report.png)

<sub>The job summary from a simulated run on a week of demo logs. 34 "GPTBot" requests came from an address OpenAI doesn't use.</sub>

Logs can be Nginx or Apache combined format, JSON lines (Cloudflare, Vercel), and `.gz`. `logs` takes several globs, comma- or newline-separated.

`verify: true` checks each bot against its operator's official IP list (OpenAI, Perplexity) or reverse DNS (Google, Apple). It downloads those public lists and makes DNS lookups; nothing from your logs is sent.

## Permissions

| Mode | Needs | Why |
|---|---|---|
| `robots-guard` | `contents: read`, `pull-requests: write` | Read the checkout, post the comment |
| `monitor` | `issues: write` | The tracking issue |
| `report` | nothing, or `issues: write` with `issue: true` | The report issue |

The default `github-token` (`${{ github.token }}`) is enough. It's only sent to the GitHub API and never printed.

<details>
<summary><b>All inputs</b></summary>

| Input | Modes | Default | What it does |
|---|---|---|---|
| `mode` | all | required | `robots-guard`, `monitor` or `report` |
| `github-token` | all | `${{ github.token }}` | Token for the comment and issues |
| `fail-on` | robots-guard, monitor | `none` | robots-guard: `search-blocked`, `any-change`. monitor: `violation`, `change`. Comma-separate several |
| `path` | robots-guard | common locations | robots.txt files to check, comma- or newline-separated |
| `comment` | robots-guard | `true` | `false` writes the job summary only |
| `url` | monitor | | Your site or its robots.txt URL |
| `expect` | monitor | | Policy to enforce, such as `training: blocked, search: allowed` |
| `issue-title` | monitor, report | `botlens: robots.txt monitor` / `botlens: AI crawler report` | Issue title |
| `logs` | report | | Log files or globs |
| `since` | report | | Only recent requests: `7d`, `24h` or a date |
| `compare` | report | | Compare the latest N days with the N days before, such as `7d` |
| `robots-url` | report | | Show each bot's robots.txt policy and count requests to blocked pages |
| `verify` | report | `false` | Catch fake bots (downloads public IP lists, makes DNS lookups) |
| `issue` | report | `false` | Also create or update one issue with the report |

</details>

<details>
<summary><b>All outputs</b></summary>

| Output | Modes | Value |
|---|---|---|
| `changed` | robots-guard, monitor | `true` when an AI crawler's access changed |
| `search-blocked` | robots-guard, monitor | `true` when an AI search crawler became blocked |
| `violation` | monitor | `true` when robots.txt doesn't match `expect` |
| `issue-number` | monitor, report | The tracking or report issue |
| `report` | all | The Markdown report |
| `requests` | report | Requests counted |
| `ai-requests` | report | Requests from AI crawlers |
| `ai-visits` | report | Visits from AI products such as ChatGPT and Perplexity |
| `fake-requests` | report | Requests from fake AI bots (with `verify: true`) |
| `stats` | report | Key numbers as JSON |

```yaml
      - uses: ckgiri/botlens-action@v1
        id: robots
        with:
          mode: robots-guard
      - if: steps.robots.outputs.search-blocked == 'true'
        run: echo "Someone should look at this robots.txt change"
```

</details>

## FAQ

**Where do the logs come from?**
From you. GitHub runners can't see your web server, so add a step that downloads them first: from S3 or another bucket, over SSH, or from your host's log export. botlens-action reads whatever files `logs` matches.

**Does it send my logs or robots.txt anywhere?**
No. Everything is analyzed on the runner. The only network calls are to the GitHub API (comment, issues), your robots.txt URL (`monitor`, `robots-url`) and, with `verify: true`, the operators' public IP lists and DNS.

**How is this different from the botlens CLI?**
Same engine: [botlens](https://www.npmjs.com/package/botlens) is bundled inside. The action adds the GitHub parts: comparing robots.txt between the base branch and the PR, the sticky PR comment, the tracking issue with change history, job summaries and outputs. On your own machine, `npx botlens access.log` is quicker.

**Why does a "partial" policy count as allowed?**
A bot that may crawl most of the site but not `/admin/` is still crawling you. "Blocked" means `Disallow: /` for that bot.

**My robots.txt is generated by the app. Can it be checked?**
Not from the code. Use `monitor` with your site's URL, on a schedule or after each deploy.

## License

MIT © CK Giri
