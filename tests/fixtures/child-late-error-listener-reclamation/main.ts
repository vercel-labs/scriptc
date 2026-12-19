// A late 'error' listener on a settled child must not be retained: nothing
// can emit after the terminal event, and the dynamic adapter retains the
// child, so a stored listener would keep the child and its closure alive for
// the life of the process. Run under LeakSanitizer, this program reports a
// leak if the registration is kept.
import { spawn } from "node:child_process";

let child: ReturnType<typeof spawn> | undefined = spawn(process.execPath, ["-e", "0"], {
  stdio: "ignore",
});

child.on("close", () => {
  child?.on("error", () => {});
  child = undefined;
});
