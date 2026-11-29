import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const botlens = JSON.parse(readFileSync("node_modules/botlens/package.json", "utf8")) as { version: string };

export default defineConfig({
  define: { __BOTLENS_VERSION__: JSON.stringify(botlens.version) },
  test: { testTimeout: 30_000, hookTimeout: 30_000 },
});
