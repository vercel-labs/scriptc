/* The typed overlay's record typedefs: a field whose name is `any` is still a
 * named field, so the record keeps its type. The typedef `any` index that the
 * overlay uses is also covered on its own: it learns an `any` through
 * typedefs still being built, cycles included, and its work over a whole
 * plan is linear in the typedef references. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import * as ts from "../ts7/adapter.js";
import { Ts7Api } from "../ts7/api.js";
import { Ts7Host } from "../ts7/program-host.js";
import { Ts7RpcClient } from "../ts7/rpc-client.js";
import { TS7_FILE_SYSTEM_CALLBACKS } from "../ts7/rpc-filesystem.js";
import { spawnTs7Wire } from "../ts7/rpc-process.js";
import { ts7TestServers } from "../ts7/test-servers.js";
import { analyzeShapes } from "./analyze.js";
import { planShapeOverlay, renderShapeOverlay, TypedefAnyIndex } from "./overlay.js";
import { buildShapeReport } from "./report.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
  delete process.env["SCRIPTC_INFER_JS"];
});

/** The overlay's text for a program JavaScript file of the given source. */
function overlaid(source: string): string {
  const server = ts7TestServers().find((candidate) => candidate.ts71)!;
  const directory = mkdtempSync(join(tmpdir(), "scriptc-shape-typedef-"));
  directories.push(directory);
  const entry = join(directory, "main.js");
  writeFileSync(entry, source);
  process.env["SCRIPTC_INFER_JS"] = "1";
  const host = new Ts7Host(
    (options) =>
      new Ts7Api(
        new Ts7RpcClient(
          spawnTs7Wire(server.executable, [
            "--api",
            "--cwd",
            options.cwd,
            `--callbacks=${TS7_FILE_SYSTEM_CALLBACKS}`,
          ]),
        ),
        options.fs,
        options.collectTiming,
      ),
    { cwd: directory },
  );
  try {
    const program = host.createProgram([entry], {
      strict: true,
      types: [],
      target: ts.ScriptTarget.ESNext,
      allowJs: true,
      checkJs: true,
      module: ts.ModuleKind.ESNext,
    });
    const file = program.getSourceFile(entry)!;
    const analysis = analyzeShapes(program, program.getTypeChecker());
    const report = buildShapeReport(analysis, "1");
    const plan = planShapeOverlay(analysis, report.sites, [file]);
    return renderShapeOverlay(plan).files.get(file.fileName) ?? "";
  } finally {
    host.close();
  }
}

test("a record field named any keeps the record typed", () => {
  const text = overlaid(
    "function f() { const o = { any: true, x: 1 }; return o; }\nconsole.log(f());\n",
  );
  // The field's name is not an `any` type: the record keeps its typedef and
  // the function keeps its record annotation.
  expect(text).toContain("@typedef {{any: boolean, x: number}} __shape_0");
  expect(text).toContain("@returns {__shape_0} @scriptcShape");
  expect(text).toContain("function f()");
});

test("the typedef any index learns an any through typedefs still being built", () => {
  // Helper coverage. A record that reaches `any` is held untyped, and so are
  // the records that name it, so no planShapeOverlay program produces this
  // graph; the index is exercised directly, in the planner's order: a
  // typedef's name is taken before its fields, so an inner typedef registers
  // before the outer one that names it.
  const index = new TypedefAnyIndex();
  // __shape_0 is being built and names __shape_1, which names __shape_0 back
  // before __shape_0 registers; the `any` is a field of __shape_2.
  index.register("__shape_2", ["any"]);
  index.register("__shape_1", ["__shape_0"]);
  expect(index.contains("__shape_1")).toBe(false);
  index.register("__shape_0", ["__shape_1", "__shape_2"]);
  expect(index.contains("__shape_0")).toBe(true);
  expect(index.contains("__shape_1")).toBe(true);
  // __shape_3 and __shape_4 refer to each other and reach no `any`.
  index.register("__shape_4", ["__shape_3"]);
  index.register("__shape_3", ["__shape_4", "number"]);
  expect(index.contains("__shape_3")).toBe(false);
  expect(index.contains("__shape_4 | null")).toBe(false);
  expect(index.contains("number | __shape_2")).toBe(true);
  // A field type is registered, never a field name.
  index.register("__shape_5", ["boolean", "number"]);
  expect(index.contains("__shape_5")).toBe(false);
});

test("the typedef any index does linear work across many queries", () => {
  // Records declared in dependency order: each typedef names the previous
  // one, and every typedef is queried after it registers, as the planner
  // queries each typed binding. A walk per query would visit 1, 2, ..., n
  // typedefs; the index visits each reference once and each query's own
  // references once.
  const n = 1000;
  const index = new TypedefAnyIndex();
  index.register("__shape_0", ["number"]);
  for (let i = 1; i < n; i++) {
    index.register(`__shape_${i}`, [`__shape_${i - 1}`, `__shape_${i - 1}`, "string"]);
    expect(index.contains(`__shape_${i}`)).toBe(false);
    expect(index.contains(`__shape_${i} | null`)).toBe(false);
  }
  // 2 references registered and 2 queried per typedef after the first.
  expect(index.steps).toBe(4 * (n - 1));
  // An `any` reaching the root marks every dependent once.
  const marked = new TypedefAnyIndex();
  for (let i = n - 1; i > 0; i--) marked.register(`__shape_${i}`, [`__shape_${i - 1}`]);
  marked.register("__shape_0", ["any"]);
  expect(marked.contains(`__shape_${n - 1}`)).toBe(true);
  expect(marked.steps).toBe(2 * (n - 1) + 1);
});
