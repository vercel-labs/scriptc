import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, test } from "vitest";
import { compile } from "../src/index.js";

const VARIABLES = [
  "SCRIPTC_CACHE_DIR",
  "SCRIPTC_INCR_LOWERING",
  "SCRIPTC_INCR_VERIFY",
  "SCRIPTC_LOWER_JOURNAL_DUMP",
  "SCRIPTC_UNIT_CHANGED_DUMP",
];

afterEach(() => {
  for (const name of VARIABLES) delete process.env[name];
});

/** A program in a scratch directory, built with unit reuse into its own
 * cache and without it. */
class Workspace {
  private builds = 0;
  constructor(readonly dir: string) {}

  static async create(files: Record<string, string>): Promise<Workspace> {
    const workspace = new Workspace(await mkdtemp(join(tmpdir(), "scriptc-unit-reuse-")));
    for (const [name, text] of Object.entries(files)) await workspace.write(name, text);
    return workspace;
  }

  write(name: string, text: string): Promise<void> {
    return writeFile(join(this.dir, name), text);
  }

  async edit(name: string, from: string, to: string): Promise<void> {
    const text = await readFile(join(this.dir, name), "utf8");
    expect(text, `${name} spells ${from}`).toContain(from);
    await this.write(name, text.replace(from, to));
  }

  private async lower(label: string, reuse: boolean, verify = false): Promise<string> {
    for (const name of VARIABLES) delete process.env[name];
    if (reuse) {
      process.env["SCRIPTC_CACHE_DIR"] = join(this.dir, "cache");
      process.env["SCRIPTC_INCR_LOWERING"] = "1";
      process.env["SCRIPTC_LOWER_JOURNAL_DUMP"] = join(this.dir, label);
      process.env["SCRIPTC_UNIT_CHANGED_DUMP"] = join(this.dir, `${label}.changed.json`);
      if (verify) process.env["SCRIPTC_INCR_VERIFY"] = "1";
    } else {
      // The contrast build: no reuse, which is now an explicit choice.
      process.env["SCRIPTC_INCR_LOWERING"] = "0";
    }
    const changedPath = join(this.dir, `${label}.changed.json`);
    this.changedUnits = [];
    const outPath = join(this.dir, `${label}.ir.json`);
    const result = await compile(join(this.dir, "main.ts"), {
      outDir: join(this.dir, "out"),
      outPath,
      outputKind: "ir",
      ...(this.define ? { define: this.define } : {}),
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    if (reuse) {
      try {
        this.changedUnits = JSON.parse(await readFile(changedPath, "utf8")) as string[];
      } catch {
        this.changedUnits = [];
      }
    }
    return readFile(outPath, "utf8");
  }

  /** The units with a record in the last build, recorded or applied. */
  units: string[] = [];

  /** The units the last reuse build lowered (SCRIPTC_UNIT_CHANGED_DUMP). */
  changedUnits: string[] = [];

  /** The units the reuse build of the last `build()` lowered. */
  buildChanged: string[] = [];

  /** The `--define` values of every build, when the program has them. */
  define: Record<string, string> | undefined;

  /** Builds with reuse, checks the IR against a build without it, and
   * returns the units whose stored records applied. A build in verify mode
   * follows and must give the same IR. */
  async build(): Promise<string[]> {
    const { reused, plain, applied } = await this.both();
    expect(reused).toBe(plain);
    return applied;
  }

  /** Builds with reuse and without it: the IR of each, and the units whose
   * stored records applied. A build in verify mode follows and must give
   * the IR of the build with reuse. */
  async both(): Promise<{ reused: string; plain: string; applied: string[] }> {
    const label = `build-${this.builds++}`;
    const reused = await this.lower(label, true);
    this.buildChanged = this.changedUnits;
    const plain = await this.lower(`${label}-plain`, false);
    const applied: string[] = [];
    this.units = [];
    for (const line of (await readFile(join(this.dir, label, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")) {
      // A unit without a record has a line with its reasons.
      const record = JSON.parse(line) as { name: string; applied?: boolean; reasons?: string[] };
      if (record.reasons !== undefined) continue;
      this.units.push(record.name);
      if (record.applied === true) applied.push(record.name);
    }
    this.units.sort();
    expect(await this.lower(`${label}-verify`, true, true)).toBe(reused);
    return { reused, plain, applied: applied.sort() };
  }

  dispose(): Promise<void> {
    return rm(this.dir, { recursive: true, force: true });
  }
}

const MODULES = {
  "shapes.ts": [
    "export function area(width: number, height: number): number {",
    "  return width * height;",
    "}",
    "export function label(name: string): string {",
    "  return `shape ${name}`;",
    "}",
    "export class Box {",
    "  constructor(readonly width: number) {}",
    "  scaled(by: number): number {",
    "    return this.width * by;",
    "  }",
    "  named(): string {",
    "    return label(`box ${this.width}`);",
    "  }",
    "}",
    "",
  ].join("\n"),
  "report.ts": [
    'import { Box, area } from "./shapes.js";',
    "export function report(sizes: number[]): number {",
    "  let total = 0;",
    "  for (const size of sizes) total += area(size, size);",
    "  return total;",
    "}",
    "export function describe(box: Box): string {",
    "  return `${box.named()} ${box.scaled(2)}`;",
    "}",
    "export function twice(value: number): number {",
    "  return value * 2;",
    "}",
    "",
  ].join("\n"),
  "format.ts": [
    "export function pad(text: string, width: number): string {",
    "  return text.padStart(width);",
    "}",
    "",
  ].join("\n"),
  "main.ts": [
    'import { Box, label } from "./shapes.js";',
    'import { describe, report, twice } from "./report.js";',
    'import { pad } from "./format.js";',
    'console.log(report([1, 2, 3]), describe(new Box(4)), label("main"), twice(3), pad("x", 4));',
    "",
  ].join("\n"),
};

/** Whether `applied` holds a unit named `name`. */
const has = (applied: readonly string[], name: string): boolean =>
  applied.some((unit) => unit.endsWith(`.${name}`) || unit === name);

test("an implicit instance a record added is not lowered again by a later unit", async () => {
  // The program is the corpus case for this: its second build records, and
  // its third applies the records while another unit demands the same
  // implicit instance at its call site. The recorded function is the one the
  // module must hold, and a caller that lowers against it reads its return
  // type. That caller is edited before the last build, so it lowers.
  const root = await mkdtemp(join(tmpdir(), "scriptc-unit-reuse-instance-"));
  const app = join(root, "jose");
  const entry = join(app, "main.mjs");
  const cache = join(root, "cache");
  const caller = join(app, "node_modules/jose/dist/webapi/lib/key_management.js");
  try {
    await cp(
      fileURLToPath(new URL("../../../tests/corpus/jose-jwe-asymmetric", import.meta.url)),
      app,
      { recursive: true },
    );
    for (const name of VARIABLES) delete process.env[name];
    process.env["SCRIPTC_CACHE_DIR"] = cache;
    process.env["SCRIPTC_INCR_LOWERING"] = "1";
    process.env["SCRIPTC_INCR_VERIFY"] = "1";
    const outputs: string[] = [];
    for (const build of [1, 2, 3]) {
      const outPath = join(cache, `build-${build}.ll`);
      const result = await compile(entry, {
        outDir: join(cache, "out"),
        outPath,
        outputKind: "llvm",
      });
      expect(
        result.ok,
        `build ${build}: ${result.ok ? "" : result.diagnostics.map((d) => d.code).join(",")}`,
      ).toBe(true);
      outputs.push(await readFile(outPath, "utf8"));
    }
    expect(outputs[2]).toBe(outputs[0]);
    // A caller of the instance, edited so it lowers against the record.
    const text = await readFile(caller, "utf8");
    expect(text).toContain("  checkUsage(key, usage);");
    await writeFile(
      caller,
      text.replace("  checkUsage(key, usage);", "  void 0;\n  checkUsage(key, usage);"),
    );
    const reusedPath = join(cache, "reused.ll");
    const reused = await compile(entry, {
      outDir: join(cache, "out"),
      outPath: reusedPath,
      outputKind: "llvm",
    });
    expect(reused.ok, reused.ok ? "" : reused.diagnostics.map((d) => d.code).join(",")).toBe(true);
    for (const name of VARIABLES) delete process.env[name];
    const freshPath = join(root, "fresh.ll");
    const fresh = await compile(entry, {
      outDir: join(root, "out"),
      outPath: freshPath,
      outputKind: "llvm",
    });
    expect(fresh.ok, fresh.ok ? "" : fresh.diagnostics.map((d) => d.code).join(",")).toBe(true);
    expect(await readFile(reusedPath, "utf8")).toBe(await readFile(freshPath, "utf8"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 300_000);

test("an unchanged rebuild applies every unit's stored record", async () => {
  const workspace = await Workspace.create(MODULES);
  try {
    // The first build into the cache records nothing; build()'s verify build
    // after it finds the tables and records.
    expect(await workspace.build()).toEqual([]);
    const units = workspace.units;
    expect(units.length).toBeGreaterThan(4);
    expect(await workspace.build()).toEqual(units);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("a unit that interns a shape keeps a record, and the next build applies it", async () => {
  // `make` builds a record literal its own lowering interns: the shape table
  // grows under the unit, which a record carries (type-mapper.ts
  // journalTable).
  const workspace = await Workspace.create({
    "main.ts": [
      "type Point = { x: number; y: number };",
      "function make(n: number): Point {",
      "  return { x: n, y: n * 2 };",
      "}",
      "console.log(make(2).x, make(2).y);",
      "",
    ].join("\n"),
  });
  try {
    expect(await workspace.build()).toEqual([]);
    expect(has(workspace.units, "make")).toBe(true);
    expect(has(await workspace.build(), "make")).toBe(true);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("a unit that adds a key-order note keeps a record, and the next build applies it", async () => {
  // `twice` builds a literal of a shape the init already interned: only the
  // key-order notes grow under the unit (key-order-witness.ts journalTable).
  const workspace = await Workspace.create({
    "main.ts": [
      "type Point = { x: number; y: number };",
      "const start: Point = { x: 1, y: 2 };",
      "function twice(p: Point): Point {",
      "  return { x: p.x * 2, y: p.y * 2 };",
      "}",
      "console.log(start.x, twice(start).x);",
      "",
    ].join("\n"),
  });
  try {
    expect(await workspace.build()).toEqual([]);
    expect(has(workspace.units, "twice")).toBe(true);
    expect(has(await workspace.build(), "twice")).toBe(true);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("a body edit lowers the units of its file and the units that spell its name", async () => {
  const workspace = await Workspace.create(MODULES);
  try {
    await workspace.build();
    await workspace.edit("shapes.ts", "return width * height;", "return width * height + 1;");
    const applied = await workspace.build();
    // report() spells area(); twice() and pad() spell nothing whose
    // declaration changed. The units of shapes.ts lower again.
    expect(has(applied, "report")).toBe(false);
    expect(has(applied, "twice")).toBe(true);
    expect(has(applied, "pad")).toBe(true);
    expect(has(applied, "scaled")).toBe(false);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("a signature edit lowers the units whose text spells a name it reaches", async () => {
  const workspace = await Workspace.create(MODULES);
  try {
    await workspace.build();
    await workspace.edit(
      "shapes.ts",
      "  named(): string {",
      '  named(prefix = ""): string {\n    if (prefix !== "") return prefix;',
    );
    const applied = await workspace.build();
    // The member's surface changed, and with it the type of Box: the units
    // that spell named or Box lower again, the others apply.
    expect(has(applied, "named")).toBe(false);
    expect(has(applied, "report")).toBe(true);
    expect(has(applied, "twice")).toBe(true);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("an edit above every declaration of a file keeps the other files' units", async () => {
  const workspace = await Workspace.create(MODULES);
  try {
    await workspace.build();
    await workspace.edit(
      "shapes.ts",
      "export function area",
      "// A comment.\nexport function area",
    );
    const applied = await workspace.build();
    expect(has(applied, "report")).toBe(true);
    expect(has(applied, "twice")).toBe(true);
    expect(has(applied, "scaled")).toBe(false);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("an added declaration keeps the units that do not spell its name", async () => {
  const workspace = await Workspace.create(MODULES);
  try {
    await workspace.build();
    await workspace.edit(
      "report.ts",
      "export function describe",
      "export function unused(): number {\n  return 1;\n}\nexport function describe",
    );
    const applied = await workspace.build();
    expect(has(applied, "scaled")).toBe(true);
    expect(has(applied, "label")).toBe(true);
    expect(has(applied, "pad")).toBe(true);
    expect(has(applied, "twice")).toBe(false);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("units that use a module's namespace object lower again when its exports change", async () => {
  const workspace = await Workspace.create({
    "values.ts": "export let count = 1;\nexport function bump(): void {\n  count += 1;\n}\n",
    "main.ts": [
      'import * as values from "./values.js";',
      "function keys(): string {",
      '  return Object.keys(values).join(",");',
      "}",
      "function current(): number {",
      "  return values.count;",
      "}",
      "values.bump();",
      "console.log(keys(), current());",
      "",
    ].join("\n"),
  });
  try {
    await workspace.build();
    expect(await workspace.build()).toEqual(workspace.units);
    await workspace.write(
      "values.ts",
      "export let count = 1;\nexport function bump(): void {\n  count += 1;\n}\nexport const added = 2;\n",
    );
    // Both units spell the namespace binding, whose object gained a key.
    const applied = await workspace.build();
    expect(has(applied, "keys")).toBe(false);
    expect(has(applied, "current")).toBe(false);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("a unit whose record holds another file's positions lowers again when that file changes", async () => {
  const workspace = await Workspace.create({
    "lib.ts":
      'export function add(a: number, b: number): number {\n  return a + b;\n}\nexport const label = "lib";\n',
    "main.ts": [
      'import * as lib from "./lib.js";',
      "function show(): string {",
      "  const { add: plus, label: name } = lib;",
      "  return `${name} ${plus(1, 2)}`;",
      "}",
      "function other(): number {",
      "  return 42;",
      "}",
      "console.log(show(), other());",
      "",
    ].join("\n"),
  });
  try {
    await workspace.build();
    await workspace.edit("lib.ts", "export function add", "// A comment.\nexport function add");
    // The build compares its IR, positions included, with a clean build's.
    const applied = await workspace.build();
    expect(has(applied, "other")).toBe(true);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("the first build into a cache writes the declaration tables and no unit records", async () => {
  const workspace = await Workspace.create(MODULES);
  try {
    const cache = join(workspace.dir, "cache");
    process.env["SCRIPTC_CACHE_DIR"] = cache;
    process.env["SCRIPTC_INCR_LOWERING"] = "1";
    const build = async (): Promise<void> => {
      const result = await compile(join(workspace.dir, "main.ts"), {
        outDir: join(workspace.dir, "out"),
        outPath: join(workspace.dir, "main.ir.json"),
        outputKind: "ir",
      });
      expect(result.ok).toBe(true);
    };
    const entries = async (family: string): Promise<string[]> =>
      readdir(join(cache, "units-v1", family)).catch(() => []);
    await build();
    expect(await entries("program")).toHaveLength(1);
    expect(await entries("files")).toEqual([]);
    await build();
    expect((await entries("files")).length).toBeGreaterThan(0);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

const ALIASES = {
  "values.ts": [
    "export const limit: number = 3;",
    "export const unit = 2;",
    "export default function scale(value: number): number {",
    "  return value * unit;",
    "}",
    "export { unit as step };",
    "",
  ].join("\n"),
  "main.ts": [
    'import { limit as max, step } from "./values.js";',
    'import grow from "./values.js";',
    "function cap(value: number): string {",
    "  return `${value} of ${max}`;",
    "}",
    "function stepped(value: number): number {",
    "  return value + step;",
    "}",
    "function grown(value: number): number {",
    "  return grow(value);",
    "}",
    "console.log(cap(5), stepped(1), grown(4));",
    "",
  ].join("\n"),
};

test("a renamed import lowers again when its declaration's surface changes", async () => {
  const workspace = await Workspace.create(ALIASES);
  try {
    await workspace.build();
    await workspace.edit(
      "values.ts",
      "export const limit: number = 3;",
      'export const limit = "3";',
    );
    const applied = await workspace.build();
    expect(has(applied, "cap")).toBe(false);
    expect(has(applied, "grown")).toBe(true);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("an import of a renamed export or of a default export lowers again when its declaration changes", async () => {
  const workspace = await Workspace.create(ALIASES);
  try {
    await workspace.build();
    await workspace.edit("values.ts", "export const unit = 2;", "export const unit = 5;");
    let applied = await workspace.build();
    expect(has(applied, "stepped")).toBe(false);
    expect(has(applied, "cap")).toBe(true);
    await workspace.edit(
      "values.ts",
      "export default function scale(value: number): number {",
      "export default function scale(value: number, by = 1): number {",
    );
    applied = await workspace.build();
    expect(has(applied, "grown")).toBe(false);
    expect(has(applied, "cap")).toBe(true);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("an import of an anonymous default export lowers again when its signature changes", async () => {
  const workspace = await Workspace.create({
    "values.ts": [
      "export default function (value: number): number {",
      "  return value * 2;",
      "}",
      "export function other(value: number): number {",
      "  return value + 1;",
      "}",
      "",
    ].join("\n"),
    "main.ts": [
      'import grow, { other } from "./values.js";',
      "function grown(value: number): number {",
      "  return grow(value);",
      "}",
      "function next(value: number): number {",
      "  return other(value);",
      "}",
      "console.log(grown(4), next(1));",
      "",
    ].join("\n"),
  });
  try {
    await workspace.build();
    await workspace.edit(
      "values.ts",
      "export default function (value: number): number {",
      "export default function (value: number, by = 1): number {",
    );
    const applied = await workspace.build();
    expect(has(applied, "grown")).toBe(false);
    expect(has(applied, "next")).toBe(true);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("a stored unit folds a condition --define decided, and a computed write added elsewhere stops it", async () => {
  // `mode` spells DEV and nothing of the environment, so its stored record
  // applies after `setup` gains a write through a computed name. A build
  // that reuses units therefore leaves the condition to the run: the record
  // holds both branches, where a build without reuse keeps only the one the
  // define selects until the program has such a write.
  const workspace = await Workspace.create({
    "flags.ts": 'export const DEV = process.env.NODE_ENV !== "production";\n',
    "check.ts": [
      'import { DEV } from "./flags.js";',
      "export function mode(): string {",
      "  if (DEV) {",
      '    return "development branch";',
      "  }",
      '  return "production branch";',
      "}",
      "",
    ].join("\n"),
    "setup.ts": [
      "export function setup(name: string): void {",
      "  console.log(name);",
      "}",
      "",
    ].join("\n"),
    "main.ts": [
      'import { mode } from "./check.js";',
      'import { setup } from "./setup.js";',
      'setup(["NODE", "ENV"].join("_"));',
      "console.log(mode());",
      "",
    ].join("\n"),
  });
  workspace.define = { "process.env.NODE_ENV": "production" };
  const development = '"development branch"';
  try {
    await workspace.both();
    const before = await workspace.both();
    expect(has(before.applied, "mode")).toBe(true);
    // The stored unit folds the condition, as the build without reuse does:
    // its record carries the writer census it was lowered with, so reuse
    // keeps the fold instead of leaving it to the run.
    expect(before.reused).not.toContain(development);
    expect(before.plain).not.toContain(development);
    await workspace.edit("setup.ts", "console.log(name);", 'process.env[name] = "development";');
    // build() holds the IR with reuse to the IR without it, which now
    // evaluates the condition too: the write the edit adds can change the
    // variable the condition names, so the record that folded it stops
    // applying and its unit lowers again, as setup's does.
    const applied = await workspace.build();
    expect(has(applied, "mode")).toBe(false);
    expect(has(applied, "setup")).toBe(false);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("the changed-unit set names what a build lowered, and nothing it applied", async () => {
  const workspace = await Workspace.create(MODULES);
  try {
    await workspace.build();
    const unchangedApplied = await workspace.build();
    expect(unchangedApplied.length).toBeGreaterThan(4);
    // An unchanged rebuild still lowers the units no record covers; it never
    // lowers a unit that applied.
    const unchangedLowered = workspace.buildChanged;
    expect(unchangedLowered.every((unit) => !unchangedApplied.includes(unit))).toBe(true);

    await workspace.edit("shapes.ts", "return width * height;", "return width * height + 1;");
    const applied = await workspace.build();
    const changed = workspace.buildChanged;
    expect(changed.length).toBeGreaterThan(0);
    // What lowered and what applied are disjoint and sorted.
    expect(changed.every((unit) => !applied.includes(unit))).toBe(true);
    expect([...changed].sort()).toEqual(changed);
    // The edit lowers more than the unchanged rebuild did: its file's units
    // join the unrecorded ones.
    expect(changed.length).toBeGreaterThan(unchangedLowered.length);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

test("a class expression's lowered units join the changed set", async () => {
  // The constructor and methods of a class expression are registered while
  // lowering and own no source file: they must still be named when a build
  // lowers their bodies again.
  const workspace = await Workspace.create({
    "main.ts": [
      "const Box = class {",
      "  value(): number {",
      "    return 1;",
      "  }",
      "};",
      "console.log(new Box().value());",
      "",
    ].join("\n"),
  });
  try {
    await workspace.build();
    await workspace.build();
    await workspace.edit("main.ts", "return 1;", "return 2;");
    await workspace.build();
    const changed = workspace.buildChanged;
    expect(changed.some((unit) => unit.includes(".value"))).toBe(true);
  } finally {
    await workspace.dispose();
  }
}, 300_000);

/** A program whose unit reads a fetch handle's body, and a module it imports
 * for its side effect only: no declaration of `patch.ts` is spelled by the
 * unit, so editing that module's body changes no name the unit reads except
 * the member its write names. */
const FETCH_READER = {
  "main.ts": [
    'import "./patch.js";',
    "export async function body(url: string): Promise<string> {",
    "  const res = await fetch(url);",
    "  return await res.text();",
    "}",
    'void body("https://example.invalid/");',
    "",
  ].join("\n"),
  "patch.ts": ["export function install(res: Response): void {", "  void res;", "}", ""].join("\n"),
};

test.each([
  ["Object.defineProperty", 'Object.defineProperty(res, "text", { value: (): string => "x" });'],
  [
    "an element assignment",
    '(res as unknown as Record<string, unknown>)["text"] = (): string => "x";',
  ],
  ["Object.assign", 'Object.assign(res, { text: (): string => "x" });'],
])(
  "a reflective definition of a body method (%s) stops the record that reads it",
  async (_form, write) => {
    // `body` lowers its `res.text()` to the native body read while no module
    // writes the member. The write arrives in a module the unit does not
    // spell, so the whole-program fact that decides the call (a fetch
    // handle's own members, handle-properties.ts) flips without a changed
    // declaration name reaching the unit. Its applied record must not keep
    // the native read: the would-be replacement never runs in Node's place.
    const workspace = await Workspace.create(FETCH_READER);
    try {
      await workspace.build();
      const before = await workspace.both();
      expect(before.reused).toContain("fetch.responseText");
      await workspace.edit("patch.ts", "void res;", write);
      const after = await workspace.both();
      expect(after.reused).toBe(after.plain);
      expect(after.reused).not.toContain("fetch.responseText");
      expect(after.applied).not.toContain("body");
    } finally {
      await workspace.dispose();
    }
  },
  300_000,
);
