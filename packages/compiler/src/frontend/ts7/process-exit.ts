/* Whether a TypeScript server process has exited.
 *
 * The protocol's end-of-stream error asks this once, so a crashed helper is
 * named instead of reading as framing damage. A completed process its parent
 * has not reaped keeps its pid as a zombie, and a signal-0 probe still reports
 * it as present, so the probe reads the process state where the host exposes
 * one: Linux's /proc, `ps` elsewhere POSIX. Windows has no zombies, so signal 0
 * answers exactly there. A probe that cannot run answers "exited" only when
 * the process is provably gone; an inconclusive probe costs the hint, never a
 * wrong claim. */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function processHasExited(pid: number): boolean {
  if (process.platform === "win32") {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }
  if (process.platform === "linux") {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      // After the parenthesized command name, the state is the first field.
      const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
      return state === "Z" || state === "X";
    } catch {
      // No such process: the probe found no entry to read.
      return true;
    }
  }
  const result = spawnSync("ps", ["-o", "state=", "-p", String(pid)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error !== undefined || result.stdout === null) return false;
  // `ps` exits non-zero when it found no such process; a zombie's state
  // starts with Z.
  if (result.status !== 0) return true;
  const state = result.stdout.trim();
  return state === "" || state.startsWith("Z");
}
