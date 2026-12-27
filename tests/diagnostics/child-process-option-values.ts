// The execFile and exec callback forms bind no option values, so a
// Windows-only member whose value has to be evaluated (a call) has no place
// to run there and is refused by name instead of being dropped.
import { exec, execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

function hidden(): boolean {
  return true;
}
function piped(): "pipe" {
  return "pipe";
}

execFile("/bin/echo", [], { encoding: "utf8", windowsHide: hidden() }, () => {});
exec("echo", { windowsHide: hidden() }, () => {});

// The promisified forms do not run such a value either, and spawnSync cannot
// place it beside a stdio mode known only at run time, nor read a runtime
// stdio slot after a slot whose value has to be evaluated.
const run = promisify(execFile);
const spare = process.argv.length > 9;
const mode: "pipe" | "inherit" = spare ? "inherit" : "pipe";

void run("/bin/echo", [], { windowsHide: hidden() });
spawnSync("/bin/echo", [], { stdio: mode, windowsHide: hidden() });
spawnSync("/bin/echo", [], { stdio: [piped(), mode, "pipe"] });
