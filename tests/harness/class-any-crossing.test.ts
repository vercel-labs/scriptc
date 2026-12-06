/* A class instance that crosses into untyped code. Only the operations the
 * untyped side performs become dynamic; the class's typed methods keep their
 * bodies, and mutations made through the untyped reference answer to typed
 * code as Node answers them.
 *
 * These cannot be corpus programs: coverage requires every corpus program to
 * be fully static, and a crossing into `any` is a dynamic-tier finding by
 * definition. Each row compares the binary's stdout, stderr and exit code
 * with Node 24 on the same source. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { analyze, compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const outDir = join(
  import.meta.dirname,
  "../../node_modules/.cache/scriptc-tests/class-any-crossing",
);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

interface Run {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function runNode(entry: string): Promise<Run> {
  return run(process.execPath, [entry]);
}

async function run(file: string, args: string[]): Promise<Run> {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, { encoding: "utf8" });
    return { stdout, stderr, exitCode: 0 };
  } catch (err) {
    const e = err as { code?: unknown; stdout?: string; stderr?: string };
    if (typeof e.code !== "number") throw err;
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? "", exitCode: e.code };
  }
}

/** Writes `source`, builds it, and returns Node's and the binary's runs. */
async function compare(name: string, source: string): Promise<{ expected: Run; actual: Run }> {
  const dir = mkdtempSync(join(tmpdir(), `scriptc-class-any-${name}-`));
  try {
    mkdirSync(outDir, { recursive: true });
    const entry = join(dir, "main.ts");
    writeFileSync(entry, source);
    const outPath = join(outDir, name);
    const result = await compile(entry, { outPath, outDir, sanitize });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const expected = await runNode(entry);
    const actual = await run(outPath, []);
    return { expected, actual };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("an untyped write and an added property answer to typed reads", async () => {
  const { expected, actual } = await compare(
    "write",
    `class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  get double(): number { return this.value * 2; }
  add(delta: number): number { this.value += delta; return this.value; }
}
const box = new Box(1);
function untyped(v: any): void {
  v.value = 3;
  v.extra = 7;
  console.log(Object.keys(v).join(","), v.extra);
}
untyped(box);
console.log(box.add(2), box.double, Object.keys(box).join(","));
`,
  );
  expect(actual).toEqual(expected);
});

test("a replaced method, and its removal, answer to typed calls", async () => {
  const { expected, actual } = await compare(
    "replace",
    `class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  add(delta: number): number { this.value += delta; return this.value; }
}
const box = new Box(1);
function replace(v: any): void { v.add = function (d: number) { return 42 + d; }; }
function restore(v: any): void { delete v.add; }
replace(box);
console.log(box.add(2));
restore(box);
console.log(box.add(3));
`,
  );
  expect(actual).toEqual(expected);
});

test("a redefined declared field answers to typed reads", async () => {
  const { expected, actual } = await compare(
    "redefine",
    `class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  get double(): number { return this.value * 2; }
}
const box = new Box(1);
function untyped(v: any): void {
  Object.defineProperty(v, "value", { value: 10, writable: true, enumerable: true, configurable: true });
  console.log(v.value);
}
untyped(box);
console.log(box.double);
`,
  );
  expect(actual).toEqual(expected);
});

test("a crossing nothing observes leaves the class and its methods static", () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-class-any-ignored-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(
      entry,
      `class Box {
  value: number;
  constructor(value: number) { this.value = value; }
  add(delta: number): number { this.value += delta; return this.value; }
}
function ignore(v: any): void { console.log("ignored", typeof v); }
const box = new Box(1);
ignore(box);
console.log(box.add(2));
`,
    );
    const { coverage } = analyze(entry);
    const dynamic = coverage.strictDynamic?.dynamicTier?.entries ?? [];
    expect(dynamic.map((entry) => entry.name)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
