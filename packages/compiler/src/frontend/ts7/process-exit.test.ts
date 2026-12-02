import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import { processHasExited } from "./process-exit.js";

test("a running process has not exited", () => {
  expect(processHasExited(process.pid)).toBe(false);
});

test("a process that finished has exited, reaped or not", () => {
  const child = spawnSync("sh", ["-c", "exit 0"]);
  expect(child.pid).toBeGreaterThan(0);
  // The child is gone and reaped: no entry to read, or none to signal.
  expect(processHasExited(child.pid!)).toBe(true);
});
