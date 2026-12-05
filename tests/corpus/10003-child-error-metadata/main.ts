// child_process execFile's callback error carries Node's metadata: a spawn
// failure answers the errno name and no killed/signal properties, an exit
// failure answers the numeric status with killed false and signal null, and
// a child the timeout killed answers code null, killed true and the signal.
import { execFile } from "node:child_process";

execFile("/definitely-not-a-scriptc-binary", [], (missing) => {
  if (missing === null) return console.log("missing no error");
  console.log("missing", String(missing.code), String(missing.killed), String(missing.signal));
  execFile("/bin/sh", ["-c", "exit 3"], (failed) => {
    if (failed === null) return console.log("exit3 no error");
    console.log("exit3", String(failed.code), String(failed.killed), String(failed.signal));
    execFile("/bin/sh", ["-c", "sleep 5"], { timeout: 200 }, (killed) => {
      if (killed === null) return console.log("timeout no error");
      console.log("timeout", String(killed.code), String(killed.killed), String(killed.signal));
    });
  });
});
