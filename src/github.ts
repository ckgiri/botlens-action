import { ActionError } from "./toolkit.js";

export interface Issue {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  html_url?: string;
  pull_request?: unknown;
}

export interface Comment {
  id: number;
  body?: string | null;
  html_url?: string;
}

export class GitHubApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Minimal GitHub REST client. Never logs the token. */
export class GitHub {
  private readonly base: string;

  constructor(
    private readonly token: string,
    readonly repo: string,
    apiUrl = "https://api.github.com",
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new ActionError(`GITHUB_REPOSITORY should look like owner/repo, got "${repo}".`);
    this.base = apiUrl.replace(/\/+$/, "");
  }

  async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    if (!this.token) throw new ActionError('No GitHub token. Pass "github-token" (the default is ${{ github.token }}).');
    const send = () =>
      fetch(`${this.base}${path}`, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${this.token}`,
          "x-github-api-version": "2022-11-28",
          "user-agent": "botlens-action",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    let res: Response;
    try {
      res = await send();
    } catch (error) {
      // A dropped keep-alive connection fails before the request is handled. Retry reads and
      // edits once; never a POST, which could post a second comment.
      if (method === "POST") throw networkError(method, path, error);
      await new Promise((r) => setTimeout(r, 1000));
      try {
        res = await send();
      } catch (again) {
        throw networkError(method, path, again);
      }
    }
    if (!res.ok) {
      let detail = "";
      try {
        detail = ((await res.json()) as { message?: string }).message ?? "";
      } catch {
        // not JSON
      }
      throw new GitHubApiError(`GitHub API ${method} ${path} failed: HTTP ${res.status}${detail ? ` (${detail})` : ""}`, res.status);
    }
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  /** Every page of a list endpoint (100 per page, up to 3,000 items). */
  async paginate<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= 30; page++) {
      const items = await this.request<T[]>("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      all.push(...items);
      if (items.length < 100) break;
    }
    return all;
  }

  /** Create or update the one comment on an issue or PR that contains `marker`. */
  async upsertComment(issue: number, marker: string, body: string): Promise<{ comment: Comment; created: boolean }> {
    const existing = await this.findComment(issue, marker);
    if (existing) {
      const comment = await this.request<Comment>("PATCH", `/repos/${this.repo}/issues/comments/${existing.id}`, { body });
      return { comment, created: false };
    }
    const comment = await this.request<Comment>("POST", `/repos/${this.repo}/issues/${issue}/comments`, { body });
    return { comment, created: true };
  }

  async findComment(issue: number, marker: string): Promise<Comment | undefined> {
    const comments = await this.paginate<Comment>(`/repos/${this.repo}/issues/${issue}/comments`);
    return comments.find((c) => c.body?.includes(marker));
  }

  /**
   * The issue whose body contains `marker`, preferring an open one, newest first.
   * Found by marker, not label: a token without push access can't set labels.
   */
  async findIssue(marker: string): Promise<Issue | undefined> {
    const issues = await this.paginate<Issue>(`/repos/${this.repo}/issues?state=all&sort=created&direction=desc`);
    const matches = issues.filter((i) => !i.pull_request && i.body?.includes(marker));
    return matches.find((i) => i.state === "open") ?? matches[0];
  }

  createIssue(title: string, body: string): Promise<Issue> {
    return this.request<Issue>("POST", `/repos/${this.repo}/issues`, { title, body });
  }

  updateIssue(number: number, fields: { title?: string; body?: string; state?: "open" | "closed" }): Promise<Issue> {
    return this.request<Issue>("PATCH", `/repos/${this.repo}/issues/${number}`, fields);
  }

  comment(issue: number, body: string): Promise<Comment> {
    return this.request<Comment>("POST", `/repos/${this.repo}/issues/${issue}/comments`, { body });
  }
}

function networkError(method: string, path: string, error: unknown): Error {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : error instanceof Error ? error.message : String(error);
  return new GitHubApiError(`GitHub API ${method} ${path} failed: ${cause}`, 0);
}

/** Explain the usual cause of a 403/404 from the API. */
export function permissionHint(error: unknown, permission: string): string {
  const status = error instanceof GitHubApiError ? error.status : 0;
  const message = error instanceof Error ? error.message : String(error);
  if (status === 403 || status === 404) {
    return `${message}. Give the job "permissions: ${permission}". Pull requests from forks get a read-only token, so their comment can't be posted; the job summary still has the report.`;
  }
  return message;
}
