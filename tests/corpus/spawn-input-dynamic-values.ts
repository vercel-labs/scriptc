// Node's `input` member takes a truthy value into stdio[0] and leaves a
// falsy one absent — "" , 0, NaN, false, null and undefined all pipe no
// input — and a truthy value that is not a string (or a view) throws
// ERR_INVALID_ARG_TYPE under the "options.stdio[0]" name, after the file,
// argument, environment and maxBuffer checks. A checked-dynamic member (an
// untyped value) follows the same rule at run time.
import { spawnSync, execSync, execFileSync } from "node:child_process";

function report(label: string, run: () => string): void {
  try {
    console.log(`${label}: ${JSON.stringify(run())}`);
  } catch (error) {
    console.log(`${label}: threw ${(error as any).code} | ${(error as Error).message}`);
  }
}

const values: any[] = [null, undefined, 0, false, NaN, "", "hello", 5, true, {}, [], Symbol("s"), () => 1];
for (const value of values) {
  report(`spawnSync ${typeof value} ${String(value)}`, () =>
    String(spawnSync("/bin/cat", [], { encoding: "utf8", input: value }).stdout),
  );
}

const nil: any = null;
const zero: any = 0;
const five: any = 5;
const text: any = "hi";
report("execSync null", () => execSync("/bin/cat", { encoding: "utf8", input: nil }));
report("execSync zero", () => execSync("/bin/cat", { encoding: "utf8", input: zero }));
report("execSync text", () => execSync("/bin/cat", { encoding: "utf8", input: text }));
report("execSync five", () => execSync("/bin/cat", { encoding: "utf8", input: five }));
report("execFileSync null", () => execFileSync("/bin/cat", [], { encoding: "utf8", input: nil }));
report("execFileSync zero", () => execFileSync("/bin/cat", [], { encoding: "utf8", input: zero }));
report("execFileSync text", () => execFileSync("/bin/cat", [], { encoding: "utf8", input: text }));
report("execFileSync five", () => execFileSync("/bin/cat", [], { encoding: "utf8", input: five }));

// Node's earlier checks win over the stdio[0] type refusal.
report("env NUL then input", () =>
  String(spawnSync("/bin/cat", [], { input: five, env: { A: "x\0" } as any }).stdout),
);
report("file NUL then input", () => String(spawnSync("/bin/c\0at", [], { input: five }).stdout));
report("arg NUL then input", () => String(spawnSync("/bin/cat", ["a\0b"], { input: five }).stdout));
report("maxBuffer then input", () => String(spawnSync("/bin/cat", [], { input: five, maxBuffer: -1 }).stdout));
report("stdio ignore then input", () =>
  String(spawnSync("/bin/cat", [], { input: five, stdio: "ignore" }).stdout),
);

// The member evaluates once, where it sits.
let log: string[] = [];
function note(tag: string, value: any): any {
  log.push(tag);
  return value;
}
report("member runs once", () => {
  log = [];
  const result = spawnSync("/bin/cat", [], { encoding: "utf8", input: note("input", "x") });
  return `${String(result.stdout)} ${log.join(",")}`;
});

// A refused input arms no capture limit for the next launch.
report("after refusal", () => {
  try {
    spawnSync("/bin/cat", [], { input: five, maxBuffer: 4 });
  } catch {
    // the refusal above
  }
  // A leaked 4-byte limit would refuse this capture.
  return String(spawnSync("/bin/cat", [], { encoding: "utf8", input: "0123456789" }).stdout);
});
