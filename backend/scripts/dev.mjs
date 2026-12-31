// Starts the backend and restarts it when its code or .env changes.
//
// Not `node --watch`: on Windows, reading a PDF loads the PDF library, which updates that
// file's "last opened" time; node takes this for a change and restarts mid-read.
// `tsx watch` ignores node_modules, but hangs when `concurrently` gives it an open stdin,
// so it is started without one.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const tsx = fileURLToPath(import.meta.resolve("tsx/cli"));
const args = [tsx, "watch", "--include", ".env", "--env-file=.env", "src/index.ts"];
const child = spawn(process.execPath, args, { stdio: ["ignore", "inherit", "inherit"] });
child.on("exit", (code) => process.exit(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
