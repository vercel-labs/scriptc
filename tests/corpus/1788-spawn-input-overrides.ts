import { spawnSync } from "node:child_process";

let log: string[] = [];
function note(tag: string, value: string): string {
  log.push(tag);
  return value;
}
function take(tag: string, value: boolean): boolean {
  log.push(tag);
  return value;
}
function throwingValue(): string {
  log.push("throw-value");
  throw new Error("early-value");
}
function throwingCond(): boolean {
  log.push("throwing-cond");
  throw new Error("early-cond");
}
function report(label: string, stdout: string): void {
  console.log(`${label}: ${JSON.stringify(stdout)} log: ${log.join(",")}`);
}

// Two conditional spreads: the last PRESENT one wins, and every condition
// and value still runs once, in source order.
for (const a of [true, false]) {
  for (const b of [true, false]) {
    log = [];
    const result = spawnSync("/bin/cat", [], {
      encoding: "utf8",
      ...(take(`a-cond-${a}`, a) ? { input: note("a-value", "A") } : {}),
      ...(take(`b-cond-${b}`, b) ? { input: note("b-value", "B") } : {}),
    });
    report(`two spreads a=${a} b=${b}`, String(result.stdout));
  }
}

// A spread followed by an explicit input: the explicit one overrides, and
// the spread's value still runs when its condition holds.
for (const a of [true, false]) {
  log = [];
  const result = spawnSync("/bin/cat", [], {
    encoding: "utf8",
    ...(take(`s-cond-${a}`, a) ? { input: note("s-value", "S") } : {}),
    input: note("x-value", "X"),
  });
  report(`spread then explicit a=${a}`, String(result.stdout));
}

// An explicit input followed by a spread: the spread overrides when present.
for (const b of [true, false]) {
  log = [];
  const result = spawnSync("/bin/cat", [], {
    encoding: "utf8",
    input: note("x-value", "X"),
    ...(take(`s-cond-${b}`, b) ? { input: note("s-value", "S") } : {}),
  });
  report(`explicit then spread b=${b}`, String(result.stdout));
}

// An explicit `input: undefined` reads as ABSENT, so it clears an earlier
// spread's input.
for (const a of [true, false]) {
  log = [];
  const result = spawnSync("/bin/cat", [], {
    encoding: "utf8",
    ...(take(`u-cond-${a}`, a) ? { input: note("u-value", "U") } : {}),
    input: undefined,
  });
  report(`undefined after spread a=${a}`, String(result.stdout));
}

// A throwing VALUE in an EARLIER contributor propagates, in order.
log = [];
try {
  spawnSync("/bin/cat", [], {
    encoding: "utf8",
    ...(take("throw-cond", true) ? { input: throwingValue() } : {}),
    ...(take("later-cond", true) ? { input: note("later-value", "L") } : {}),
  });
  console.log("no throw (value)");
} catch (error) {
  console.log(`value throw: ${(error as Error).message} log: ${log.join(",")}`);
}

// A throwing CONDITION in an EARLIER contributor propagates before later
// contributors run.
log = [];
try {
  spawnSync("/bin/cat", [], {
    encoding: "utf8",
    ...(throwingCond() ? { input: note("unreachable-value", "U") } : {}),
    ...(take("later-cond", true) ? { input: note("later-value", "L") } : {}),
  });
  console.log("no throw (condition)");
} catch (error) {
  console.log(`condition throw: ${(error as Error).message} log: ${log.join(",")}`);
}
