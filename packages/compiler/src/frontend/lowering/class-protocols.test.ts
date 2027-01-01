/* `ClassProtocols.carriesIdentity` decides whether a value keeps its identity
 * by walking a type's union arms and array elements. A declared type that
 * contains itself (`type Tree = number | Tree[]`) turns that walk into a
 * cycle, and a walk with no record of the types it has entered never ends:
 * the recursion overflowed the stack (#5611). The two call sites wrap the walk
 * in `attempt`, so a guarded frontend silently answered "no" while the
 * compiler built without stack checks (Windows) died with
 * STATUS_STACK_OVERFLOW. These tests drive the walk directly, without
 * `attempt`: a recursive union answers from its arms, whether or not the type
 * that repeats carries identity. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import * as ts from "../ts7/adapter.js";
import { Ts7Api } from "../ts7/api.js";
import { Ts7Host } from "../ts7/program-host.js";
import { Ts7RpcClient } from "../ts7/rpc-client.js";
import { TS7_FILE_SYSTEM_CALLBACKS } from "../ts7/rpc-filesystem.js";
import { spawnTs7Wire } from "../ts7/rpc-process.js";
import { ts7TestServers } from "../ts7/test-servers.js";
import { ClassProtocols } from "./class-protocols.js";

const server = ts7TestServers().find((candidate) => candidate.ts71)!;

/** What the identity walk answers for the declared type of the parameter
 * named `parameter`, driven without the `attempt` wrapper its call sites
 * use. */
function carriesIdentity(text: string, parameter: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-class-protocols-"));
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
    { cwd: dir },
  );
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, text);
    const program = host.createProgram([entry], {
      strict: true,
      types: [],
      target: ts.ScriptTarget.ESNext,
    });
    const source = program.getSourceFile(entry)!;
    const checker = program.getTypeChecker();
    let type: ts.Type | undefined;
    ts.walkPreorder(source, (node) => {
      if (!ts.isParameter(node) || !ts.isIdentifier(node.name)) return undefined;
      if (node.name.text === parameter) type = checker.getTypeAtLocation(node.name);
      return undefined;
    });
    expect(type, `the program declares a parameter ${parameter}`).toBeDefined();
    const protocols = new ClassProtocols(checker, [source], () => false);
    return (
      protocols as unknown as {
        carriesIdentity(type: ts.Type, marked: ReadonlySet<ts.Symbol>): boolean;
      }
    ).carriesIdentity(type!, new Set<ts.Symbol>());
  } finally {
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a recursive union answers from its arms instead of overflowing the stack", () => {
  // No arm keeps its identity: the number arm is a value, and the array arm
  // holds the union this walk entered.
  expect(
    carriesIdentity(
      `type Tree = number | Tree[];
function f(tree: Tree): number { return Array.isArray(tree) ? tree.length : tree; }`,
      "tree",
    ),
  ).toBe(false);
  // The JSON-shaped union reaches itself through an array element as well.
  expect(
    carriesIdentity(
      `type Json = null | number | Json[] | { [key: string]: Json };
function f(json: Json): number { return typeof json === "number" ? 1 : 2; }`,
      "json",
    ),
  ).toBe(false);
});

test("a recursive union keeps the identity of the class arm it reaches", () => {
  // The class arm answers even where the walk repeats the union through the
  // array arm first.
  expect(
    carriesIdentity(
      `class Box { constructor(readonly value: number) {} }
type Boxes = Box | Boxes[];
function f(boxes: Boxes): number { return Array.isArray(boxes) ? boxes.length : boxes.value; }`,
      "boxes",
    ),
  ).toBe(true);
  // The class is reached beside the repeating array arm.
  expect(
    carriesIdentity(
      `class Box { constructor(readonly value: number) {} }
type Nested = number | Nested[] | Box[];
function f(nested: Nested): number {
  return Array.isArray(nested) ? nested.length : typeof nested === "number" ? nested : 1;
}`,
      "nested",
    ),
  ).toBe(true);
});
