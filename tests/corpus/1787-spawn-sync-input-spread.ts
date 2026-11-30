import { spawnSync } from "node:child_process";

function absentForm(input: string | undefined): string {
  const result = spawnSync("/bin/cat", [], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  return String(result.stdout);
}

function presentForm(input: string | undefined): string {
  const result = spawnSync("/bin/cat", [], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    ...(input !== undefined ? { input } : {}),
  });
  return String(result.stdout);
}

console.log(`absent form, present: ${JSON.stringify(absentForm("hello"))}`);
console.log(`absent form, absent: ${JSON.stringify(absentForm(undefined))}`);
console.log(`present form, present: ${JSON.stringify(presentForm("hello"))}`);
console.log(`present form, absent: ${JSON.stringify(presentForm(undefined))}`);
