// The value an ExecException carries survives an inferred local: @types/node
// declares `code` a number, but a spawn failure answers the errno name as a
// string (and a signal leaves null). The binding holds what Node answers.
import { execFile } from "node:child_process";

execFile("/definitely-not-a-scriptc-binary-xyz", [], (error) => {
  if (error === null) return;
  const code = error.code;
  const optional = error?.code;
  console.log("spawn", typeof code, String(code), typeof optional, String(optional));
  execFile("/bin/sh", ["-c", "exit 3"], (failed) => {
    if (failed === null) return;
    const status = failed.code;
    const statusOptional = failed?.code;
    console.log("exit", typeof status, String(status), typeof statusOptional, String(statusOptional));
  });
});
