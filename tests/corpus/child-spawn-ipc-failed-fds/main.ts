// @skip-darwin (no /proc)
// Failing spawns with an ipc stdio slot must not accumulate channel fds:
// the failure path closes the parent side of the channel it opened.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

function fdCount(): number {
  return readdirSync("/proc/self/fd").length;
}

async function round(): Promise<void> {
  for (let i = 0; i < 32; i++) {
    const child = spawn("/definitely/not/a/binary", [], {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    child.on("error", () => {});
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 100));
}

async function main(): Promise<void> {
  // Two rounds: the growth between them isolates the channel fds, so the
  // loop's own lazily opened descriptors cannot skew the reading.
  await round();
  const first = fdCount();
  await round();
  console.log("fd growth", fdCount() - first);
}

main();
