// @skip-darwin (no /proc)
// A failed spawn with piped stdio must not leave its pipe read ends open:
// two rounds, so the growth between them isolates the spawn's descriptors.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";

function fdCount(): number {
  return readdirSync("/proc/self/fd").length;
}

async function round(withEnd: boolean): Promise<void> {
  for (let i = 0; i < 32; i++) {
    const child = spawn("/definitely/not/a/binary", [], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.on("error", () => {});
    if (withEnd) {
      // 'end' listeners alone must not keep the husk (and its read end)
      // alive: the EOF is still read and the stream still ends.
      const out = child.stdout;
      if (out !== null) out.on("end", () => {});
      const err = child.stderr;
      if (err !== null) err.on("end", () => {});
    }
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 100));
}

async function main(): Promise<void> {
  await round(false);
  const first = fdCount();
  await round(false);
  console.log("plain growth", fdCount() - first);
  await round(true);
  const second = fdCount();
  await round(true);
  console.log("end growth", fdCount() - second);
}

main();
