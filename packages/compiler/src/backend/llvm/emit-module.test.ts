import { expect, test } from "vitest";
import { STRING, VOID, type IrFunction, type IrModule, type IrType } from "../../ir/ir.js";
import { LlEmitter } from "./emitter.js";
import { textOfPart } from "../../text-parts.js";

const loc = { file: "large-metadata.ts", start: 0, end: 0 };

/** A program whose entry does nothing. */
function emptyModule(): IrModule {
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    functions: [{ name: "main", params: [], returnType: VOID, locals: [], body: [], loc }],
  };
}

/** A handler that boxes a captured message of `type` (a refcounted local)
 * for a lifted closure to capture. */
function capturingHandler(name: string, type: IrType, inner: string): IrFunction {
  const done: IrType = { kind: "func", params: [], ret: VOID };
  return {
    name,
    params: [{ localId: "v", name: "v", type }],
    returnType: VOID,
    captures: [],
    locals: [
      { id: "v", name: "v", type, mutable: true, boxed: true },
      { id: "f", name: "f", type: done, mutable: false },
    ],
    body: [
      {
        kind: "varDecl",
        localId: "f",
        init: { kind: "closure", fnName: inner, captures: ["v"], type: done, loc },
        loc,
      },
    ],
    loc,
  };
}

/** The closure that captures `type`: its environment-value table names the
 * type's trace stub. */
function captureFunction(name: string, type: IrType): IrFunction {
  return {
    name,
    params: [],
    returnType: VOID,
    captures: [{ localId: "v", name: "v", type }],
    locals: [],
    body: [],
    loc,
  };
}

test("a control character in input text cannot end a comment or add an instruction", () => {
  const module = emptyModule();
  module.sourceFile =
    'evil.ll\nmodule asm ".incbin \\"/etc/passwd\\""\n@evil_source = global i32 1\r@evil_cr = global i32 2';
  module.functions[0]!.name = "main\n@evil_fn = global i32 1";
  module.globals = [
    {
      id: "%g.e.x",
      name: "x\u0000@evil_global = global i32 1\u2028@evil_line = global i32 2",
      type: STRING,
      mutable: true,
    },
  ];
  const text = new LlEmitter(module, {}).emitParts().map(textOfPart).join("\n");
  const lines = text.split("\n");
  for (const injected of [
    "module asm",
    "@evil_source",
    "@evil_cr",
    "@evil_fn",
    "@evil_global",
    "@evil_line",
  ])
    expect(
      lines.some((line) => line.trimStart().startsWith(injected)),
      injected,
    ).toBe(false);
  // The comment text is still there, escaped on the original line.
  expect(text).toContain("\\u000amodule asm");
  expect(text).toContain("\\u000a@evil_source");
  expect(text).toContain("\\u000d@evil_cr");
  expect(text).toContain("\\u0000@evil_global");
  expect(text).toContain("\\u2028@evil_line");
});

test("a field-alias metadata table larger than the host's argument limit is emitted", () => {
  const emitter = new LlEmitter(emptyModule(), {});
  expectLargeFieldAliasTable(emitter);
});

test("the library module emits the same large field-alias table", () => {
  const emitter = new LlEmitter(
    {
      ...emptyModule(),
      lib: {
        profileName: "large-metadata",
        prefix: "sc_large",
        initSymbol: "sc_large_init",
        sinkRegisterSymbol: "sc_large_sink",
        collectSymbol: null,
        resultResetSymbol: null,
        threadInstances: false,
        exports: [],
        trapOverlays: [],
      },
    },
    {},
  );
  expectLargeFieldAliasTable(emitter);
});

test("an async entry with a large refcounted-global set emits its pending exits", () => {
  // The pending-exit epilogue carries a release pair per refcounted global
  // (topPendingExitLines). Spreading that array into the entry's push()
  // overflows the engine's argument limit on a large program; every global
  // must still be released there.
  const tags = 80_000;
  const module = emptyModule();
  module.globals = Array.from({ length: tags }, (_, i) => ({
    id: `%g.n${i}`,
    name: `n${i}`,
    type: STRING,
    mutable: true,
  }));
  const entry = module.functions[0]!;
  entry.async = true;
  const lines = new LlEmitter(module, {}).emitParts().map(textOfPart).join("\n").split("\n");
  const pendingLoads = lines.filter((line) => /^ {2}%gp\d+ = load ptr/.test(line));
  expect(pendingLoads).toHaveLength(tags);
  expect(lines.some((line) => line.includes(`; n${tags - 1}`))).toBe(true);
});

test("a chunked module defines the http trace stubs its environment tables name", () => {
  // The environment-value table (an internal constant) names a per-module
  // trace stub, and helperDefs defines the stubs of the kinds it recorded.
  // A range emitter records the kind where its bodies trace the capture; the
  // merging emitter defines it, so the range's result must carry the set.
  const httpReq: IrType = { kind: "httpReq" };
  const httpRes: IrType = { kind: "httpRes" };
  const module: IrModule = {
    ...emptyModule(),
    functions: [
      ...emptyModule().functions,
      capturingHandler("handler", httpReq, "innerReq"),
      capturingHandler("responder", httpRes, "innerRes"),
      captureFunction("innerReq", httpReq),
      captureFunction("innerRes", httpRes),
    ],
  };
  for (const chunks of [1, 2, 4]) {
    const llvm = new LlEmitter(module, { functionChunks: chunks })
      .emitParts()
      .map(textOfPart)
      .join("\n");
    expect(llvm).toContain("@__sc_trace_http_req");
    expect(llvm).toContain("@__sc_trace_http_res");
    expect(llvm).toContain("define internal void @__sc_trace_http_req(");
    expect(llvm).toContain("define internal void @__sc_trace_http_res(");
  }
});

test("a worker range's http trace stubs are defined by the merging emitter", () => {
  // #4986: a range emitted by a worker process records the trace stubs its
  // bodies name in its journal result, and the merging emitter defines them.
  // Without the set on ChunkResult, the environment-value table names a
  // stub the module never defines (scriptc 0.5.1's invalid IR).
  const httpRes: IrType = { kind: "httpRes" };
  const module: IrModule = {
    ...emptyModule(),
    functions: [
      ...emptyModule().functions,
      capturingHandler("responder", httpRes, "innerRes"),
      captureFunction("innerRes", httpRes),
    ],
  };
  const parent = new LlEmitter(module, {});
  const range = parent.chunkEmitter();
  for (const fn of module.functions) range.emitFunction(fn);
  // A worker hands its result over as plain JSON (emit-module.ts).
  parent.mergeChunk(JSON.parse(JSON.stringify(range.chunkResult())));
  expect(parent.traceStubs.has("httpRes")).toBe(true);
  expect(parent.helperDefs().join("\n")).toContain("define internal void @__sc_trace_http_res(");
});

test("a source file keeps its partition group number when a file is added", () => {
  const before = groupLines(["a.ts", "b.ts"], "main.ts");
  const after = groupLines(["a.ts", "b.ts", "c.ts"], "main.ts");
  expect(after.length).toBe(before.length + 1);
  expect(after.slice(0, before.length)).toEqual(before);
});

test("a source file's partition group number is its place in function order", () => {
  // The helper hashes a group's key to choose its partitions, so the number
  // is the placement itself, not a label: it follows the module's function
  // order. Hashing the file name here (#2950) moved whole files to other
  // partitions and cost tsc-ts about 1.5% on trpc c1.
  expect(groupLines(["b.ts", "a.ts"], "main.ts")).toEqual([
    "; scriptc-group 0",
    "; scriptc-group 1",
    "; scriptc-group 2",
  ]);
});

test("a source file's partition group number does not depend on the program's directory", () => {
  expect(groupLines(["/home/one/src/a.ts"], "/home/one/src/main.ts")).toEqual(
    groupLines(["/home/two/build/src/a.ts"], "/home/two/build/src/main.ts"),
  );
});

/** The group lines a module emits for `files`, with `sourceFile` as its
 * entry. */
function groupLines(files: string[], sourceFile: string): string[] {
  const module: IrModule = { ...emptyModule(), sourceFile };
  const main = module.functions[0];
  if (main !== undefined) main.loc = { file: sourceFile, start: 0, end: 0 };
  files.forEach((file, index) =>
    module.functions.push({
      name: `helper${index}`,
      params: [],
      returnType: VOID,
      locals: [],
      body: [],
      loc: { file, start: 0, end: 0 },
    }),
  );
  return new LlEmitter(module, {})
    .emitParts()
    .join("\n")
    .split("\n")
    .filter((line) => /^; scriptc-group \d+$/.test(line));
}

/** Seeds the table the issue's reproduction builds (one tag per field
 * category, two metadata lines each) and checks every line is emitted in the
 * table's order. */
function expectLargeFieldAliasTable(emitter: LlEmitter): void {
  const tags = 100_000;
  for (let i = 0; i < tags; i++) emitter.fieldAliasTags.set(`field:f${i}`, 2 + i * 2);

  // The emitted text's lines: parts are arbitrary chunks (the fold returns one
  // per definition), so join them as the writer does before reading lines.
  const lines = emitter.emitParts().map(textOfPart).join("\n").split("\n");
  expect(lines.join("\n").split('!0 = !{!"scriptc native fields"}').length - 1).toBe(1);
  const first = lines.findIndex((line) => line.includes('!"field:f0"'));
  const middle = lines.findIndex((line) => line.includes(`!"field:f${tags >> 1}"`));
  const last = lines.findIndex((line) => line.includes(`!"field:f${tags - 1}"`));
  expect(first).toBeGreaterThan(-1);
  expect(middle).toBeGreaterThan(first);
  expect(last).toBeGreaterThan(middle);
  expect(lines.filter((line) => line.startsWith("!"))).toHaveLength(1 + tags * 2);
}
