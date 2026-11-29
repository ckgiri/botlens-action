import { existsSync, readdirSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

const MAGIC = /[*?[\]{}]/;

function segmentRegex(segment: string): RegExp {
  let re = "";
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i]!;
    if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = segment.indexOf("}", i);
      if (end === -1) re += "\\{";
      else {
        re += `(?:${segment
          .slice(i + 1, end)
          .split(",")
          .map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"))
          .join("|")})`;
        i = end;
      }
    } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}

function walk(dir: string, parts: string[], out: Set<string>): void {
  if (!parts.length) {
    if (existsSync(dir) && statSync(dir).isFile()) out.add(dir);
    return;
  }
  const [head, ...rest] = parts as [string, ...string[]];
  if (head === "**") {
    walk(dir, rest, out); // zero directories
    for (const entry of safeList(dir)) if (entry.isDirectory() && !entry.name.startsWith(".")) walk(join(dir, entry.name), parts, out);
    return;
  }
  if (!MAGIC.test(head)) {
    walk(join(dir, head), rest, out);
    return;
  }
  const re = segmentRegex(head);
  for (const entry of safeList(dir)) if (re.test(entry.name)) walk(join(dir, entry.name), rest, out);
}

function safeList(dir: string) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * Files matching a glob (`*`, `?`, `**`, `{a,b}`), relative to `cwd` unless absolute.
 * Forward or back slashes both work, so the same pattern runs on Linux, macOS and Windows runners.
 */
export function globFiles(pattern: string, cwd: string): string[] {
  const normalized = pattern.replace(/\\/g, "/");
  const absolute = isAbsolute(pattern) || /^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/");
  const parts = normalized.split("/");
  let root = absolute ? (parts[0] === "" ? "/" : `${parts[0]}/`) : cwd;
  let rest = absolute ? parts.slice(1) : parts;
  rest = rest.filter((p) => p !== "" && p !== ".");
  // Walk from the longest literal prefix.
  while (rest.length > 1 && !MAGIC.test(rest[0]!)) {
    root = join(root, rest[0]!);
    rest = rest.slice(1);
  }
  const out = new Set<string>();
  walk(resolve(root), rest, out);
  return [...out].sort();
}
