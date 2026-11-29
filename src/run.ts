import { createContext } from "./context.js";
import { robotsGuard } from "./guard.js";
import { monitorMode } from "./monitor.js";
import { reportMode } from "./report.js";
import { ActionError, command, defaultIo, getInput, type Io } from "./toolkit.js";

export type Mode = "robots-guard" | "monitor" | "report";

/** Allowed "fail-on" values per mode. The first one is the default. */
const FAIL_ON: Record<Mode, string[]> = {
  "robots-guard": ["none", "search-blocked", "any-change"],
  monitor: ["none", "violation", "change"],
  report: ["none"],
};

export function resolveMode(io: Io): Mode {
  const mode = getInput(io.env, "mode").toLowerCase();
  if (mode === "robots-guard" || mode === "monitor" || mode === "report") return mode;
  if (!mode) throw new ActionError('Input "mode" is required: robots-guard (pull requests), monitor (a live robots.txt) or report (server logs).');
  throw new ActionError(`Input "mode" must be robots-guard, monitor or report, got "${mode}".`);
}

/** Run the action. Returns the process exit code. */
export async function run(io: Io = defaultIo()): Promise<number> {
  try {
    const mode = resolveMode(io);
    io.log(`botlens-action: ${mode}`);
    const ctx = createContext(io, FAIL_ON[mode], mode);
    if (mode === "robots-guard") return await robotsGuard(ctx);
    if (mode === "monitor") return await monitorMode(ctx);
    return await reportMode(ctx);
  } catch (error) {
    const message = error instanceof ActionError ? error.message : error instanceof Error ? (error.stack ?? error.message) : String(error);
    command(io, "error", message);
    return 1;
  }
}
