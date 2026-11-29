import { appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

export type Env = Record<string, string | undefined>;

/** Raised for anything the user can fix (bad input, missing permission). Printed without a stack trace. */
export class ActionError extends Error {}

export interface Io {
  env: Env;
  log: (line: string) => void;
}

export const defaultIo = (): Io => ({ env: process.env, log: (line) => process.stdout.write(`${line}\n`) });

/** Input as GitHub passes it: INPUT_<NAME> with spaces replaced by _ and upper-cased (dashes kept). */
export function getInput(env: Env, name: string): string {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}

export function getBoolean(env: Env, name: string, fallback: boolean): boolean {
  const value = getInput(env, name).toLowerCase();
  if (!value) return fallback;
  if (["true", "yes", "1", "on"].includes(value)) return true;
  if (["false", "no", "0", "off"].includes(value)) return false;
  throw new ActionError(`Input "${name}" must be true or false, got "${value}".`);
}

/** Comma- or newline-separated list. */
export const splitList = (value: string): string[] =>
  value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);

const escapeData = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

export const command = (io: Io, name: string, message: string) => io.log(`::${name}::${escapeData(message)}`);

export function setOutput(io: Io, name: string, value: string): void {
  const file = io.env.GITHUB_OUTPUT;
  if (!file) {
    io.log(`output ${name}=${value.length > 200 ? `${value.slice(0, 200)}…` : value}`);
    return;
  }
  let delimiter = `botlens_${randomBytes(8).toString("hex")}`;
  while (value.includes(delimiter)) delimiter = `botlens_${randomBytes(8).toString("hex")}`;
  appendFileSync(file, `${name}<<${delimiter}\n${value}\n${delimiter}\n`, "utf8");
}

export function writeSummary(io: Io, markdown: string): void {
  const file = io.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, `${markdown}\n`, "utf8");
}
