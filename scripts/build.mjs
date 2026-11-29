// Bundle the action (and botlens) into dist/index.js, so it runs without npm install.
// `node scripts/build.mjs --check` builds in memory and fails if dist/ is out of date.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = new URL("..", import.meta.url);
const check = process.argv.includes("--check");
const botlens = JSON.parse(readFileSync(new URL("node_modules/botlens/package.json", root), "utf8"));

const result = await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  legalComments: "inline",
  define: { __BOTLENS_VERSION__: JSON.stringify(botlens.version) },
  banner: { js: `// botlens-action, bundled with botlens ${botlens.version}. Source: https://github.com/ckgiri/botlens-action` },
  write: !check,
  logLevel: check ? "warning" : "info",
});

const distPackage = `${JSON.stringify({ type: "module" }, null, 2)}\n`;
if (check) {
  const read = (path) => {
    try {
      return readFileSync(new URL(path, root), "utf8");
    } catch {
      return "";
    }
  };
  const built = result.outputFiles[0].text;
  if (read("dist/index.js") !== built || read("dist/package.json") !== distPackage) {
    console.error("dist/ is out of date. Run npm run build and commit dist/.");
    process.exit(1);
  }
  console.log("dist/ is up to date.");
} else {
  // dist/index.js is an ES module, even if it's ever run without the root package.json.
  writeFileSync(new URL("dist/package.json", root), distPackage);
}
