// @skip-darwin (no /proc)
// A send-only IPC spawn (no 'message' or 'disconnect' listener ever arms
// the reader) must still close its two parent channel descriptors when the
// child exits; otherwise one-way jobs leak two fds per spawn.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

function fdCount(): number {
  return readdirSync("/proc/self/fd").length;
}

function one(): Promise<void> {
  return new Promise((resolve) => {
    const child = spawn("/bin/true", [], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    child.on("error", () => {});
    child.send({ ping: 1 });
    child.on("exit", () => resolve());
  });
}

async function round(): Promise<void> {
  for (let i = 0; i < 200; i++) await one();
}

async function main(): Promise<void> {
  // Two rounds: the growth between them isolates the channel descriptors
  // from the loop's own lazily opened ones.
  await round();
  const first = fdCount();
  await round();
  console.log("fd growth", fdCount() - first);
}

main();
