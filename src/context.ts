import { readFileSync } from "node:fs";
import { GitHub } from "./github.js";
import { ActionError, getInput, splitList, type Env, type Io } from "./toolkit.js";

declare const __BOTLENS_VERSION__: string;
export const BOTLENS_VERSION = typeof __BOTLENS_VERSION__ !== "undefined" ? __BOTLENS_VERSION__ : "dev";

export const footer = (extra = "") =>
  `<sub>${extra ? `${extra} · ` : ""}Checked with [botlens](https://www.npmjs.com/package/botlens) ${BOTLENS_VERSION} · [botlens-action](https://github.com/ckgiri/botlens-action)</sub>`;

export interface Context {
  io: Io;
  env: Env;
  workspace: string;
  repo: string;
  eventName: string;
  event: Record<string, any>;
  token: string;
  failOn: Set<string>;
  /** Created on first use, so a mode that doesn't call the API never needs a token. */
  github(): GitHub;
}

export function readEvent(env: Env): Record<string, any> {
  const path = env.GITHUB_EVENT_PATH;
  if (!path) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
  } catch (error) {
    throw new ActionError(`Couldn't read the event payload at GITHUB_EVENT_PATH: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** "fail-on" as a set. Several values may be comma-separated. */
export function parseFailOn(value: string, allowed: string[], mode: string): Set<string> {
  const items = splitList(value.toLowerCase());
  const set = new Set<string>();
  for (const item of items.length ? items : ["none"]) {
    if (!allowed.includes(item)) {
      throw new ActionError(`Input "fail-on" must be ${allowed.map((a) => `"${a}"`).join(", ")} in ${mode} mode, got "${item}".`);
    }
    set.add(item);
  }
  if (set.size > 1) set.delete("none");
  return set;
}

export function createContext(io: Io, allowedFailOn: string[], mode: string): Context {
  const env = io.env;
  const token = getInput(env, "github-token");
  let client: GitHub | undefined;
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
    },
  };
}
