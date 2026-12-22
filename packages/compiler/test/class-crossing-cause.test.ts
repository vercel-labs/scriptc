import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { analyze } from "../src/index.js";
import type { UntypedCause } from "../src/diagnostics/dynamic-tier.js";

/** The SC6107 entries of `source`, in report order (empty when it is
 * fully static). */
function strictEntries(source: string) {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-class-crossing-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, source);
    const { coverage } = analyze(entry);
    return coverage.strictDynamic?.dynamicTier?.entries ?? [];
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function crossingOf(entries: ReturnType<typeof strictEntries>, prefix: string) {
  const entry = entries.find((candidate) => candidate.name.startsWith(prefix));
  expect(
    entry,
    `no entry starting with ${prefix} among ${entries.map((e) => e.name).join(", ")}`,
  ).toBeDefined();
  const cause = entry!.cause;
  expect(cause?.kind, `${prefix} has no class-crossing cause`).toBe("class-crossing");
  return cause as Extract<UntypedCause, { kind: "class-crossing" }>;
}

test("a class instance handed to an `any` parameter names the crossing", () => {
  const entries = strictEntries(`
class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  get double(): number { return this.value * 2; }
  add(delta: number): number { this.value += delta; return this.value; }
}
function untyped(value: any): void {
  console.log(value.double);
}
const box = new Box(1);
untyped(box);
console.log(box.add(2), box.double);
`);
  const crossing = crossingOf(entries, "class.branchProperties");
  expect(crossing).toMatchObject({
    className: "Box",
    parameter: { name: "value", type: "any" },
  });
  // The crossing is `untyped(box)`, not the helper's inherited location in
  // `untyped`'s body.
  expect(crossing.where).toBe("main.ts:12");
});

test("an interface-typed parameter and its name are reported", () => {
  const entries = strictEntries(`
interface Sink { write(text: string): void }
class Log implements Sink {
  prefix = "";
  write(text: string): void { this.emit(text); }
  emit(text: string): void { this.twice(text); }
  twice(text: string): void { console.log(text + text); }
}
function use(sink: Sink): void { sink.write("hi"); }
const log = new Log();
use(log);
log.emit("x");
`);
  const use = entries.find((entry) => entry.name === "use");
  expect(use).toBeDefined();
  const cause = use!.cause;
  expect(cause).toMatchObject({
    kind: "class-crossing",
    className: "Log",
    parameter: { name: "sink", type: "Sink" },
  });
  expect((cause as Extract<UntypedCause, { kind: "class-crossing" }>).where).toBe("main.ts:11");
  // The methods the interface call reaches through `this` stay static.
  const names = entries.map((entry) => entry.name);
  expect(names).not.toContain("Log.write");
  expect(names).not.toContain("Log.emit");
  expect(names).not.toContain("Log.twice");
});

test("typed method bodies stay static while the crossing's helpers are dynamic", () => {
  const entries = strictEntries(`
class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  add(delta: number): number { this.value += delta; return this.value; }
  sub(delta: number): number { this.value -= delta; return this.value; }
}
function untyped(value: any): void { value.add = function () { return 9; }; }
const box = new Box(1);
untyped(box);
console.log(box.add(2), box.sub(2));
`);
  // The typed bodies `Box.add` and `Box.sub` are not in the dynamic tier;
  // only the crossing's user function and generated class helpers are.
  const names = entries.map((entry) => entry.name);
  expect(names).not.toContain("Box.add");
  expect(names).not.toContain("Box.sub");
  expect(names.some((name) => name.startsWith("class."))).toBe(true);
});

test("the untyped side may delete, redefine and replace, and the cause stays the crossing", () => {
  const entries = strictEntries(`
class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  get double(): number { return this.value * 2; }
  add(delta: number): number { this.value += delta; return this.value; }
}
const box = new Box(1);
function untyped(v: any): void {
  delete v.value;
  Object.defineProperty(v, "value", { value: 10, writable: true });
  v.add = function () { return 42; };
  const f = v.add;
  console.log(v.value, f(1));
}
untyped(box);
console.log(box.double);
`);
  // The read of `v.add` looks the method up without a dynamic operation of
  // its own (an instance without own properties reads its prototype data), so
  // the method value it selects is the helper that names the crossing.
  const crossing = crossingOf(entries, "method.value:%Box.add");
  expect(crossing.where).toBe("main.ts:16");
  expect(entries.map((entry) => entry.name)).not.toContain("Box.add");
});

test("an untyped callback checked into a signature accepting the class names the check", () => {
  const entries = strictEntries(`
class Box {
  value = 1;
  get double(): number { return this.value * 2; }
}
const box = new Box();
console.log(box.value);
const dynamic: any = { cb: (value: any) => { console.log(value.double); } };
const cb: (box: Box) => void = dynamic.cb;
void cb;
`);
  const crossing = crossingOf(entries, "class.branchProperties");
  expect(crossing).toMatchObject({ className: "Box", callback: true });
  expect(crossing.where).toBe("main.ts:9");
});

test("an instance built in the argument still names the receiving parameter", () => {
  const entries = strictEntries(`
class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  get double(): number { return this.value * 2; }
}
function untyped(value: any): void { console.log(value.double); }
untyped(new Box(1));
`);
  const crossing = crossingOf(entries, "class.branchProperties");
  expect(crossing).toMatchObject({
    className: "Box",
    parameter: { name: "value", type: "any" },
  });
  expect(crossing.where).toBe("main.ts:8");
});

test("an instance returned by a call in the argument still names the receiving parameter", () => {
  const entries = strictEntries(`
class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  get double(): number { return this.value * 2; }
}
function makeBox(): Box { return new Box(1); }
function untyped(value: any): void { console.log(value.double); }
untyped(makeBox());
`);
  const crossing = crossingOf(entries, "class.branchProperties");
  expect(crossing).toMatchObject({
    className: "Box",
    parameter: { name: "value", type: "any" },
  });
  expect(crossing.where).toBe("main.ts:9");
});
