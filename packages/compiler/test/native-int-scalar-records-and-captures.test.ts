import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildFromIr } from "../../experimental/ir.js";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  type IrInputEnvelope,
} from "../src/ir/external-format.js";
import {
  BOOL,
  I64,
  STRING,
  U64,
  VOID,
  type IrExpr,
  type IrModule,
  type IrType,
} from "../src/ir/ir.js";
import { IR_VERSION, serializeModule } from "../src/ir/serialize.js";

test("native-int records scalarize without allocation, i64/u64 value captures compile cleanly, and i64 stack unions work under ASan", async () => {
  const loc = { file: "native-int-scalar-records.ir.json", start: 0, end: 1 };
  const recT: IrType = { kind: "record", shapeId: "r_Pair" };
  const fnI64: IrType = { kind: "func", params: [I64], ret: I64 };
  const unionT: IrType = { kind: "union", unionId: "u_int" };
  const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
  const i64 = (n: number): IrExpr => ({
    kind: "numLit",
    value: n,
    spelling: String(n),
    type: I64,
    loc,
  });
  const u64 = (n: number): IrExpr => ({
    kind: "numLit",
    value: n,
    spelling: String(n),
    type: U64,
    loc,
  });
  const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });

  const mod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    records: [
      {
        id: "r_Pair",
        fields: [
          { name: "a", type: I64 },
          { name: "b", type: U64 },
        ],
      },
    ],
    unions: [{ id: "u_int", arms: [I64, BOOL] }],
    functions: [
      {
        name: "makePair",
        params: [{ localId: "x", name: "x", type: I64 }],
        returnType: recT,
        locals: [{ id: "x", name: "x", type: I64, mutable: false }],
        body: [
          {
            kind: "return",
            value: {
              kind: "recordLit",
              fields: [
                {
                  name: "a",
                  value: {
                    kind: "bin",
                    op: "+",
                    left: ref("x", I64),
                    right: i64(5),
                    type: I64,
                    loc,
                  },
                },
                {
                  name: "b",
                  value: {
                    kind: "bin",
                    op: "+",
                    left: {
                      kind: "libCall",
                      fn: "int.i64ToU64",
                      args: [ref("x", I64)],
                      type: U64,
                      loc,
                    },
                    right: u64(10),
                    type: U64,
                    loc,
                  },
                },
              ],
              type: recT,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "apply",
        params: [
          { localId: "v", name: "v", type: I64 },
          { localId: "f", name: "f", type: fnI64 },
        ],
        returnType: I64,
        locals: [
          { id: "v", name: "v", type: I64, mutable: false },
          { id: "f", name: "f", type: fnI64, mutable: false },
        ],
        body: [
          {
            kind: "return",
            value: {
              kind: "callValue",
              callee: ref("f", fnI64),
              args: [ref("v", I64)],
              type: I64,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "addCap",
        params: [{ localId: "v", name: "v", type: I64 }],
        captures: [
          { localId: "c_i", name: "c_i", type: I64 },
          { localId: "c_u", name: "c_u", type: U64 },
        ],
        returnType: I64,
        locals: [
          { id: "c_i", name: "c_i", type: I64, mutable: false, boxed: true },
          { id: "c_u", name: "c_u", type: U64, mutable: false, boxed: true },
          { id: "v", name: "v", type: I64, mutable: false },
        ],
        body: [
          {
            kind: "return",
            value: {
              kind: "bin",
              op: "+",
              left: {
                kind: "bin",
                op: "+",
                left: ref("v", I64),
                right: ref("c_i", I64),
                type: I64,
                loc,
              },
              right: {
                kind: "libCall",
                fn: "int.u64ToI64",
                args: [ref("c_u", U64)],
                type: I64,
                loc,
              },
              type: I64,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "sumScalarized",
        params: [{ localId: "n", name: "n", type: I64 }],
        returnType: I64,
        locals: [
          { id: "n", name: "n", type: I64, mutable: false },
          { id: "p", name: "p", type: recT, mutable: false },
        ],
        body: [
          {
            kind: "varDecl",
            localId: "p",
            init: { kind: "call", callee: "makePair", args: [ref("n", I64)], type: recT, loc },
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "bin",
              op: "+",
              left: {
                kind: "recordGet",
                obj: ref("p", recT),
                shapeId: "r_Pair",
                field: "a",
                type: I64,
                loc,
              },
              right: {
                kind: "libCall",
                fn: "int.u64ToI64",
                args: [
                  {
                    kind: "recordGet",
                    obj: ref("p", recT),
                    shapeId: "r_Pair",
                    field: "b",
                    type: U64,
                    loc,
                  },
                ],
                type: I64,
                loc,
              },
              type: I64,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [
          { id: "c_i", name: "c_i", type: I64, mutable: false, boxed: true },
          { id: "c_u", name: "c_u", type: U64, mutable: false, boxed: true },
          { id: "u", name: "u", type: unionT, mutable: false },
          { id: "res", name: "res", type: I64, mutable: false },
        ],
        body: [
          { kind: "varDecl", localId: "c_i", init: i64(100), loc },
          { kind: "varDecl", localId: "c_u", init: u64(23), loc },
          {
            kind: "varDecl",
            localId: "u",
            init: { kind: "unionWrap", unionId: "u_int", tag: 0, value: i64(7), type: unionT, loc },
            loc,
          },
          {
            kind: "varDecl",
            localId: "res",
            init: {
              kind: "bin",
              op: "+",
              left: {
                kind: "bin",
                op: "+",
                left: {
                  kind: "call",
                  callee: "sumScalarized",
                  args: [i64(20)],
                  type: I64,
                  loc,
                },
                right: {
                  kind: "call",
                  callee: "apply",
                  args: [
                    i64(5),
                    {
                      kind: "closure",
                      fnName: "addCap",
                      captures: ["c_i", "c_u"],
                      type: fnI64,
                      loc,
                    },
                  ],
                  type: I64,
                  loc,
                },
                type: I64,
                loc,
              },
              right: {
                kind: "unionNarrow",
                unionId: "u_int",
                tag: 0,
                value: ref("u", unionT),
                type: I64,
                loc,
              },
              type: I64,
              loc,
            },
            loc,
          },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              args: [
                {
                  kind: "strConcat",
                  left: str("sum="),
                  right: {
                    kind: "libCall",
                    fn: "int.i64ToString",
                    args: [ref("res", I64), i64(10)],
                    type: STRING,
                    loc,
                  },
                  type: STRING,
                  loc,
                },
              ],
              type: BOOL,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
    ],
  };

  const env: IrInputEnvelope = {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: mod.irVersion,
    runtimeAbi: { min: 55, max: 55 },
    capabilities: ["core-static", "ints", "records", "unions", "closures"],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  const text = `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;

  // sumScalarized(20) = (20+5) + (20+10) = 55; apply(5, addCap(100,23)) = 128; u = 7 -> 190
  const dir = mkdtempSync(join(tmpdir(), "scriptc-int-scalar-rec-"));
  try {
    const relPath = join(dir, "rel");
    const rel = await buildFromIr(text, {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe("sum=190");

    // Verify sumScalarized allocated no r_Pair record!
    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const sumIr = /^define .*@sc_b?f_sumScalarized\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(sumIr).not.toContain("@sc_new_r_Pair");
    expect(sumIr).not.toContain("@sc_f_makePair");

    const sanPath = join(dir, "san");
    const san = await buildFromIr(text, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe("sum=190");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
