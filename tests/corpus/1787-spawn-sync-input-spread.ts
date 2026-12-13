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

// A SELECTED spread whose value is undefined: Node reads the input as
// absent, and the spread still clears an earlier contributor. Both
// orientations, and a value that is still evaluated for its side effect.
const absentValue: string | undefined = undefined;
const presentValue: string | undefined = "present";

function spreadValue(input: string | undefined, cond: boolean): string {
  const result = spawnSync("/bin/cat", [], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    ...(cond ? { input } : {}),
  });
  return String(result.stdout);
}

function inverseSpreadValue(input: string | undefined, cond: boolean): string {
  const result = spawnSync("/bin/cat", [], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    ...(cond ? {} : { input }),
  });
  return String(result.stdout);
}

console.log(`selected undefined: ${JSON.stringify(spreadValue(absentValue, true))}`);
console.log(`selected defined: ${JSON.stringify(spreadValue(presentValue, true))}`);
console.log(`unselected undefined: ${JSON.stringify(spreadValue(absentValue, false))}`);
console.log(`inverse selected undefined: ${JSON.stringify(inverseSpreadValue(absentValue, false))}`);
console.log(`inverse selected defined: ${JSON.stringify(inverseSpreadValue(presentValue, false))}`);
console.log(`inverse unselected undefined: ${JSON.stringify(inverseSpreadValue(absentValue, true))}`);

const cleared = spawnSync("/bin/cat", [], {
  encoding: "utf8",
  maxBuffer: 1024 * 1024,
  ...(true ? { input: "earlier" } : {}),
  ...(true ? { input: absentValue } : {}),
});
console.log(`cleared by undefined spread: ${JSON.stringify(String(cleared.stdout))}`);

const afterUndefined = spawnSync("/bin/cat", [], {
  encoding: "utf8",
  maxBuffer: 1024 * 1024,
  ...(true ? { input: absentValue } : {}),
  ...(true ? { input: "later" } : {}),
});
console.log(`defined after undefined spread: ${JSON.stringify(String(afterUndefined.stdout))}`);

const literalAbsent = spawnSync("/bin/cat", [], {
  encoding: "utf8",
  maxBuffer: 1024 * 1024,
  ...(true ? { input: undefined } : {}),
});
console.log(`undefined literal spread: ${JSON.stringify(String(literalAbsent.stdout))}`);

// The selected arm evaluates the condition first, then the value, once;
// the unselected arm reads no value at all.
let spreadLog: string[] = [];
function spreadValueExpr(): string | undefined {
  spreadLog.push("value");
  return "read-once";
}
function spreadCond(log: string, cond: boolean): boolean {
  spreadLog.push(log);
  return cond;
}

const ordered = spawnSync("/bin/cat", [], {
  encoding: "utf8",
  maxBuffer: 1024 * 1024,
  ...(spreadCond("cond-true", true) ? { input: spreadValueExpr() } : {}),
});
console.log(`spread order selected: ${JSON.stringify(String(ordered.stdout))} ${spreadLog.join(",")}`);
spreadLog = [];
const orderedUnselected = spawnSync("/bin/cat", [], {
  encoding: "utf8",
  maxBuffer: 1024 * 1024,
  ...(spreadCond("cond-false", false) ? { input: spreadValueExpr() } : {}),
});
console.log(`spread order unselected: ${JSON.stringify(String(orderedUnselected.stdout))} ${spreadLog.join(",")}`);

// A value of the undefined TYPE still evaluates when the spread is selected.
let undefinedLog: string[] = [];
function undefinedValue(): undefined {
  undefinedLog.push("undefined-value");
  return undefined;
}
const undefinedSideEffect = spawnSync("/bin/cat", [], {
  encoding: "utf8",
  maxBuffer: 1024 * 1024,
  ...(true ? { input: undefinedValue() } : {}),
});
console.log(
  `undefined value side effect: ${JSON.stringify(String(undefinedSideEffect.stdout))} ${undefinedLog.join(",")}`,
);

// A conditional value typed `string | undefined`: the undefined arm is an
// absent input like any other.
for (const present of [true, false]) {
  const conditional = spawnSync("/bin/cat", [], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    ...(true ? { input: present ? "conditional" : undefined } : {}),
  });
  console.log(`conditional value present=${present}: ${JSON.stringify(String(conditional.stdout))}`);
}
