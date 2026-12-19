// @skip-darwin (no /proc)
// A send-only IPC spawn (no 'message' or 'disconnect' listener ever arms
// the reader) must close its parent channel descriptors before 'exit' is
// delivered: a listener that counts descriptors in the exit handler sees
// Node's count. And the channel must not accumulate across one-way jobs.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

function fdCount(): number {
  return readdirSync("/proc/self/fd").length;
}

// Resolves with the descriptor growth seen inside the child's exit handler:
// Node closes the channel before it dispatches 'exit', so this is 0.
function exitExcess(): Promise<number> {
  return new Promise((resolve) => {
    const before = fdCount();
    const child = spawn("/bin/true", [], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
    child.on("error", () => {});
    child.send({ ping: 1 });
    child.on("exit", () => resolve(fdCount() - before));
  });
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
  // Warm the loop's own lazily opened descriptors.
  await exitExcess();
  // Every fresh child must see Node's count inside its exit handler.
  const excesses: number[] = [];
  for (let i = 0; i < 30; i++) excesses.push(await exitExcess());
  console.log("exit fds", excesses.join(","));
  console.log("nonzero", excesses.filter((count) => count !== 0).length);

  // Two rounds: the growth between them isolates the channel descriptors
  // from the loop's own lazily opened ones.
  await round();
  const first = fdCount();
  await round();
  console.log("fd growth", fdCount() - first);
}

main();
