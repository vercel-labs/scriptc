// The callback error of exec/execFile and the caught error of the sync
// forms carry Node's `code`: a NUMBER for a non-zero exit, the errno NAME
// (a string, ENOENT/EACCES) when the spawn itself failed, null after a
// signal, and ETIMEDOUT for a timeout kill. killed and signal follow Node,
// and cmd/stdout/stderr keep their shapes. The reads below happen on the
// declared error types (@types/node declares ExecException.code as a number
// even though a spawn failure answers a string).
import { exec, execFile, execFileSync, spawnSync } from "node:child_process";
import type { ExecException, ExecFileException } from "node:child_process";

function shape(code: unknown, killed: unknown, signal: unknown): string {
  return `${typeof code} ${String(code)} ${String(killed)} ${String(signal)}`;
}

// cmd/stdout/stderr are not lowered from the declared error types; read them
// off the object the runtime builds, as Node exposes them.
function meta(error: unknown): string {
  const e = error as { cmd?: unknown; stdout?: unknown; stderr?: unknown } | null;
  return `${typeof e?.cmd} ${String(e?.cmd)} ${typeof e?.stdout} ${typeof e?.stderr}`;
}

await new Promise<void>((resolve) =>
  exec("true", { cwd: "/no/such/dir-xyz" }, (error) => {
    console.log(
      "exec-spawn",
      shape(error?.code, error?.killed, error?.signal),
      meta(error),
    );
    resolve();
  }),
);
await new Promise<void>((resolve) =>
  execFile("/no/such/binary-xyz", (error) => {
    console.log(
      "execFile-spawn",
      shape(error?.code, error?.killed, error?.signal),
      meta(error),
    );
    resolve();
  }),
);
await new Promise<void>((resolve) =>
  execFile("/bin/sh", ["-c", "exit 3"], (error) => {
    console.log("execFile-exit", shape(error?.code, error?.killed, error?.signal));
    resolve();
  }),
);
await new Promise<void>((resolve) =>
  exec("exit 4", (error) => {
    console.log("exec-exit", shape(error?.code, error?.killed, error?.signal));
    resolve();
  }),
);
await new Promise<void>((resolve) =>
  execFile("/bin/sh", ["-c", "sleep 5"], { timeout: 200 }, (error) => {
    console.log("execFile-timeout", shape(error?.code, error?.killed, error?.signal));
    resolve();
  }),
);
for (const [label, run] of [
  ["execFileSync-spawn", () => execFileSync("/no/such/binary-xyz")],
  ["execFileSync-exit", () => execFileSync("/bin/sh", ["-c", "exit 3"])],
  ["execFileSync-timeout", () => execFileSync("/bin/sh", ["-c", "sleep 5"], { timeout: 200 })],
] as const) {
  try {
    run();
  } catch (error) {
    const e = error as ExecFileException;
    console.log(
      label,
      shape(e.code, e.killed, e.signal),
      meta(e),
    );
  }
}
const spawned = spawnSync("/no/such/binary-xyz").error as ExecFileException | undefined;
console.log("spawnSync-spawn", shape(spawned?.code, spawned?.killed, spawned?.signal));
