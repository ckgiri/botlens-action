import { run } from "./run.js";

run().then((code) => {
  process.exitCode = code;
});
