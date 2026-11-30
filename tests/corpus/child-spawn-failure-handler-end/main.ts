// Listeners a spawn 'error' handler attaches to the failed child's piped
// stdout/stderr still receive Node's 'end': the husks end on the next tick,
// after the handler has run. (Node also emits 'close' there, stderr before
// stdout; the close ORDER is a documented divergence, see the report.)
import { spawn } from "node:child_process";

const child = spawn("/definitely/not/a/binary", [], {
  stdio: ["ignore", "pipe", "pipe"],
});
child.on("error", () => {
  const out = child.stdout;
  if (out !== null) {
    out.on("end", () => console.log("stdout end"));
  }
  const err = child.stderr;
  if (err !== null) {
    err.on("end", () => console.log("stderr end"));
  }
});
