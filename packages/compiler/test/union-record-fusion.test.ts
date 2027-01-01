import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { buildFromIr } from "../../experimental/ir.js";
import { compile } from "../src/index.js";
import {
  IR_ENVELOPE_FORMAT,
  IR_ENVELOPE_VERSION,
  type IrInputEnvelope,
} from "../src/ir/external-format.js";
import { BOOL, I64, STRING, VOID, type IrExpr, type IrModule, type IrType } from "../src/ir/ir.js";
import { IR_VERSION, serializeModule } from "../src/ir/serialize.js";

test("record-union producer-consumer fusion eliminates record/union allocations for both producer calls and ternary wraps under ASan", async () => {
  const loc = { file: "union-record-fusion.ir.json", start: 0, end: 1 };
  const addT: IrType = { kind: "record", shapeId: "r_Add" };
  const tagT: IrType = { kind: "record", shapeId: "r_Tag" };
  const opT: IrType = { kind: "union", unionId: "u_op" };
  const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
  const i64 = (n: number): IrExpr => ({
    kind: "numLit",
    value: n,
    spelling: String(n),
    type: I64,
    loc,
  });
  const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });

  const mod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    records: [
      {
        id: "r_Add",
        fields: [
          { name: "x", type: I64 },
          { name: "y", type: I64 },
        ],
      },
      {
        id: "r_Tag",
        fields: [
          { name: "label", type: STRING },
          { name: "x", type: I64 },
        ],
      },
    ],
    unions: [{ id: "u_op", arms: [addT, tagT] }],
    functions: [
      {
        name: "makeOp",
        params: [{ localId: "i", name: "i", type: I64 }],
        returnType: opT,
        locals: [{ id: "i", name: "i", type: I64, mutable: false }],
        body: [
          {
            kind: "if",
            cond: {
              kind: "bin",
              op: "===",
              left: { kind: "bin", op: "&", left: ref("i", I64), right: i64(1), type: I64, loc },
              right: i64(0),
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "return",
                value: {
                  kind: "unionWrap",
                  unionId: "u_op",
                  tag: 0,
                  value: {
                    kind: "recordLit",
                    fields: [
                      { name: "x", value: ref("i", I64) },
                      {
                        name: "y",
                        value: {
                          kind: "bin",
                          op: "+",
                          left: ref("i", I64),
                          right: i64(3),
                          type: I64,
                          loc,
                        },
                      },
                    ],
                    type: addT,
                    loc,
                  },
                  type: opT,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "unionWrap",
              unionId: "u_op",
              tag: 1,
              value: {
                kind: "recordLit",
                fields: [
                  {
                    name: "label",
                    value: {
                      kind: "strConcat",
                      left: str("tag_"),
                      right: {
                        kind: "libCall",
                        fn: "int.i64ToString",
                        args: [ref("i", I64), i64(10)],
                        type: STRING,
                        loc,
                      },
                      type: STRING,
                      loc,
                    },
                  },
                  { name: "x", value: ref("i", I64) },
                ],
                type: tagT,
                loc,
              },
              type: opT,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "evalOp",
        params: [{ localId: "op", name: "op", type: opT }],
        returnType: I64,
        locals: [
          { id: "op", name: "op", type: opT, mutable: false },
          { id: "a", name: "a", type: addT, mutable: false },
          { id: "t", name: "t", type: tagT, mutable: false },
        ],
        body: [
          {
            kind: "if",
            cond: {
              kind: "unionIsTag",
              unionId: "u_op",
              tag: 0,
              negated: false,
              value: ref("op", opT),
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "varDecl",
                localId: "a",
                init: {
                  kind: "unionNarrow",
                  unionId: "u_op",
                  tag: 0,
                  value: ref("op", opT),
                  type: addT,
                  loc,
                },
                loc,
              },
              {
                kind: "return",
                value: {
                  kind: "bin",
                  op: "+",
                  left: {
                    kind: "recordGet",
                    obj: ref("a", addT),
                    shapeId: "r_Add",
                    field: "x",
                    type: I64,
                    loc,
                  },
                  right: {
                    kind: "recordGet",
                    obj: ref("a", addT),
                    shapeId: "r_Add",
                    field: "y",
                    type: I64,
                    loc,
                  },
                  type: I64,
                  loc,
                },
                loc,
              },
            ],
            else_: [
              {
                kind: "varDecl",
                localId: "t",
                init: {
                  kind: "unionNarrow",
                  unionId: "u_op",
                  tag: 1,
                  value: ref("op", opT),
                  type: tagT,
                  loc,
                },
                loc,
              },
              {
                kind: "return",
                value: {
                  kind: "bin",
                  op: "+",
                  left: {
                    kind: "recordGet",
                    obj: ref("t", tagT),
                    shapeId: "r_Tag",
                    field: "x",
                    type: I64,
                    loc,
                  },
                  right: {
                    kind: "libCall",
                    fn: "int.f64ToI64",
                    args: [
                      {
                        kind: "strIntrinsic",
                        method: "length",
                        receiver: {
                          kind: "recordGet",
                          obj: ref("t", tagT),
                          shapeId: "r_Tag",
                          field: "label",
                          type: STRING,
                          loc,
                        },
                        args: [],
                        type: { kind: "f64" },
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
        ],
        loc,
      },
      {
        name: "runFused",
        params: [{ localId: "n", name: "n", type: I64 }],
        returnType: I64,
        locals: [
          { id: "n", name: "n", type: I64, mutable: false },
          { id: "i", name: "i", type: I64, mutable: true },
          { id: "acc", name: "acc", type: I64, mutable: true },
          { id: "op", name: "op", type: opT, mutable: false },
          { id: "v1", name: "v1", type: I64, mutable: false },
          { id: "op2", name: "op2", type: opT, mutable: false },
          { id: "v2", name: "v2", type: I64, mutable: false },
        ],
        body: [
          { kind: "varDecl", localId: "acc", init: i64(0), loc },
          {
            kind: "for",
            init: { kind: "varDecl", localId: "i", init: i64(0), loc },
            cond: {
              kind: "bin",
              op: "<",
              left: ref("i", I64),
              right: ref("n", I64),
              type: BOOL,
              loc,
            },
            update: {
              kind: "assign",
              localId: "i",
              value: { kind: "bin", op: "+", left: ref("i", I64), right: i64(1), type: I64, loc },
              loc,
            },
            body: [
              // Producer call + consumer call
              {
                kind: "varDecl",
                localId: "op",
                init: { kind: "call", callee: "makeOp", args: [ref("i", I64)], type: opT, loc },
                loc,
              },
              // Producer call + consumer call inside a binary expression (`evalOp(op) & 0xffff`)
              {
                kind: "varDecl",
                localId: "v1",
                init: {
                  kind: "bin",
                  op: "&",
                  left: { kind: "call", callee: "evalOp", args: [ref("op", opT)], type: I64, loc },
                  right: i64(65535),
                  type: I64,
                  loc,
                },
                loc,
              },
              // Ternary wrap + consumer call
              {
                kind: "varDecl",
                localId: "op2",
                init: {
                  kind: "ternary",
                  cond: {
                    kind: "bin",
                    op: "===",
                    left: {
                      kind: "bin",
                      op: "&",
                      left: ref("i", I64),
                      right: i64(1),
                      type: I64,
                      loc,
                    },
                    right: i64(0),
                    type: BOOL,
                    loc,
                  },
                  then: {
                    kind: "unionWrap",
                    unionId: "u_op",
                    tag: 0,
                    value: {
                      kind: "recordLit",
                      fields: [
                        { name: "x", value: ref("i", I64) },
                        { name: "y", value: i64(10) },
                      ],
                      type: addT,
                      loc,
                    },
                    type: opT,
                    loc,
                  },
                  else_: {
                    kind: "unionWrap",
                    unionId: "u_op",
                    tag: 1,
                    value: {
                      kind: "recordLit",
                      fields: [
                        { name: "label", value: str("ok") },
                        { name: "x", value: ref("i", I64) },
                      ],
                      type: tagT,
                      loc,
                    },
                    type: opT,
                    loc,
                  },
                  type: opT,
                  loc,
                },
                loc,
              },
              {
                kind: "varDecl",
                localId: "v2",
                init: { kind: "call", callee: "evalOp", args: [ref("op2", opT)], type: I64, loc },
                loc,
              },
              {
                kind: "assign",
                localId: "acc",
                value: {
                  kind: "bin",
                  op: "+",
                  left: ref("acc", I64),
                  right: {
                    kind: "bin",
                    op: "+",
                    left: ref("v1", I64),
                    right: ref("v2", I64),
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
          { kind: "return", value: ref("acc", I64), loc },
        ],
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [],
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              args: [
                {
                  kind: "strConcat",
                  left: str("acc="),
                  right: {
                    kind: "libCall",
                    fn: "int.i64ToString",
                    args: [
                      { kind: "call", callee: "runFused", args: [i64(20)], type: I64, loc },
                      i64(10),
                    ],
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

  let expectedAcc = 0;
  for (let i = 0; i < 20; i++) {
    const v1 = (i & 1) === 0 ? i + (i + 3) : i + `tag_${i}`.length;
    const v2 = (i & 1) === 0 ? i + 10 : i + 2;
    expectedAcc += v1 + v2;
  }

  const env: IrInputEnvelope = {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: mod.irVersion,
    runtimeAbi: { min: 55, max: 55 },
    capabilities: ["core-static", "ints", "records", "unions"],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  const text = `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;

  const dir = mkdtempSync(join(tmpdir(), "scriptc-union-fusion-"));
  try {
    const relPath = join(dir, "rel");
    const rel = await buildFromIr(text, {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe(`acc=${expectedAcc}`);

    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const runIr = /^define .*@sc_b?f_runFused\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(runIr).not.toContain("@sc_new_r_Add");
    expect(runIr).not.toContain("@sc_new_r_Tag");
    expect(runIr).not.toContain("@sc_f_makeOp");
    expect(runIr).not.toContain("@sc_f_evalOp");

    const sanPath = join(dir, "san");
    const san = await buildFromIr(text, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(`acc=${expectedAcc}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("inline recordGet(unionNarrow(param, tag)) fuses cleanly, escaping unionNarrow stays unfused, and unguarded wrong-tag narrow preserves runtime trap under ASan", async () => {
  const loc = { file: "union-record-fusion-guards.ir.json", start: 0, end: 1 };
  const addT: IrType = { kind: "record", shapeId: "r_Add" };
  const tagT: IrType = { kind: "record", shapeId: "r_Tag" };
  const opT: IrType = { kind: "union", unionId: "u_op" };
  const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
  const i64 = (n: number): IrExpr => ({
    kind: "numLit",
    value: n,
    spelling: String(n),
    type: I64,
    loc,
  });
  const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });

  const makeWrapAdd = (x: IrExpr, y: IrExpr): IrExpr => ({
    kind: "unionWrap",
    unionId: "u_op",
    tag: 0,
    value: {
      kind: "recordLit",
      fields: [
        { name: "x", value: x },
        { name: "y", value: y },
      ],
      type: addT,
      loc,
    },
    type: opT,
    loc,
  });
  const makeWrapTag = (x: IrExpr): IrExpr => ({
    kind: "unionWrap",
    unionId: "u_op",
    tag: 1,
    value: {
      kind: "recordLit",
      fields: [
        { name: "label", value: str("ok") },
        { name: "x", value: x },
      ],
      type: tagT,
      loc,
    },
    type: opT,
    loc,
  });

  // 1. Inline recordGet(unionNarrow(op, tag), field) + escaping unionNarrow(op, 0) helper call
  const goodMod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    records: [
      {
        id: "r_Add",
        fields: [
          { name: "x", type: I64 },
          { name: "y", type: I64 },
        ],
      },
      {
        id: "r_Tag",
        fields: [
          { name: "label", type: STRING },
          { name: "x", type: I64 },
        ],
      },
    ],
    unions: [{ id: "u_op", arms: [addT, tagT] }],
    functions: [
      {
        name: "readAdd",
        params: [{ localId: "a", name: "a", type: addT }],
        returnType: I64,
        locals: [{ id: "a", name: "a", type: addT, mutable: false }],
        body: [
          {
            kind: "return",
            value: {
              kind: "bin",
              op: "+",
              left: {
                kind: "recordGet",
                obj: ref("a", addT),
                shapeId: "r_Add",
                field: "x",
                type: I64,
                loc,
              },
              right: {
                kind: "recordGet",
                obj: ref("a", addT),
                shapeId: "r_Add",
                field: "y",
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
        name: "evalInlineNarrow",
        params: [{ localId: "op", name: "op", type: opT }],
        returnType: I64,
        locals: [{ id: "op", name: "op", type: opT, mutable: false }],
        body: [
          {
            kind: "if",
            cond: {
              kind: "unionIsTag",
              unionId: "u_op",
              tag: 0,
              negated: false,
              value: ref("op", opT),
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "return",
                value: {
                  kind: "bin",
                  op: "+",
                  left: {
                    kind: "recordGet",
                    obj: {
                      kind: "unionNarrow",
                      unionId: "u_op",
                      tag: 0,
                      value: ref("op", opT),
                      type: addT,
                      loc,
                    },
                    shapeId: "r_Add",
                    field: "x",
                    type: I64,
                    loc,
                  },
                  right: {
                    kind: "recordGet",
                    obj: {
                      kind: "unionNarrow",
                      unionId: "u_op",
                      tag: 0,
                      value: ref("op", opT),
                      type: addT,
                      loc,
                    },
                    shapeId: "r_Add",
                    field: "y",
                    type: I64,
                    loc,
                  },
                  type: I64,
                  loc,
                },
                loc,
              },
            ],
            else_: [
              {
                kind: "return",
                value: {
                  kind: "recordGet",
                  obj: {
                    kind: "unionNarrow",
                    unionId: "u_op",
                    tag: 1,
                    value: ref("op", opT),
                    type: tagT,
                    loc,
                  },
                  shapeId: "r_Tag",
                  field: "x",
                  type: I64,
                  loc,
                },
                loc,
              },
            ],
            loc,
          },
        ],
        loc,
      },
      {
        name: "evalEscapingNarrow",
        params: [{ localId: "op", name: "op", type: opT }],
        returnType: I64,
        locals: [{ id: "op", name: "op", type: opT, mutable: false }],
        body: [
          {
            kind: "if",
            cond: {
              kind: "unionIsTag",
              unionId: "u_op",
              tag: 0,
              negated: false,
              value: ref("op", opT),
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "return",
                value: {
                  kind: "call",
                  callee: "readAdd",
                  args: [
                    {
                      kind: "unionNarrow",
                      unionId: "u_op",
                      tag: 0,
                      value: ref("op", opT),
                      type: addT,
                      loc,
                    },
                  ],
                  type: I64,
                  loc,
                },
                loc,
              },
            ],
            else_: [{ kind: "return", value: i64(0), loc }],
            loc,
          },
        ],
        loc,
      },
      {
        name: "runInline",
        params: [{ localId: "n", name: "n", type: I64 }],
        returnType: I64,
        locals: [
          { id: "n", name: "n", type: I64, mutable: false },
          { id: "u", name: "u", type: opT, mutable: false },
          { id: "r", name: "r", type: I64, mutable: false },
        ],
        body: [
          {
            kind: "varDecl",
            localId: "u",
            init: {
              kind: "ternary",
              cond: { kind: "bin", op: "===", left: ref("n", I64), right: i64(0), type: BOOL, loc },
              then: makeWrapAdd(i64(10), i64(25)),
              else_: makeWrapTag(i64(7)),
              type: opT,
              loc,
            },
            loc,
          },
          {
            kind: "varDecl",
            localId: "r",
            init: {
              kind: "call",
              callee: "evalInlineNarrow",
              args: [ref("u", opT)],
              type: I64,
              loc,
            },
            loc,
          },
          { kind: "return", value: ref("r", I64), loc },
        ],
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [
          { id: "u", name: "u", type: opT, mutable: false },
          { id: "r", name: "r", type: I64, mutable: false },
          { id: "sum", name: "sum", type: I64, mutable: false },
        ],
        body: [
          { kind: "varDecl", localId: "u", init: makeWrapAdd(i64(3), i64(4)), loc },
          {
            kind: "varDecl",
            localId: "r",
            init: {
              kind: "call",
              callee: "evalEscapingNarrow",
              args: [ref("u", opT)],
              type: I64,
              loc,
            },
            loc,
          },
          {
            kind: "varDecl",
            localId: "sum",
            init: {
              kind: "bin",
              op: "+",
              left: {
                kind: "bin",
                op: "+",
                left: { kind: "call", callee: "runInline", args: [i64(0)], type: I64, loc },
                right: { kind: "call", callee: "runInline", args: [i64(1)], type: I64, loc },
                type: I64,
                loc,
              },
              right: ref("r", I64),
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
                  kind: "libCall",
                  fn: "int.i64ToString",
                  args: [ref("sum", I64), i64(10)],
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

  const toText = (m: IrModule): string => {
    const env: IrInputEnvelope = {
      format: IR_ENVELOPE_FORMAT,
      formatVersion: IR_ENVELOPE_VERSION,
      irVersion: m.irVersion,
      runtimeAbi: { min: 55, max: 55 },
      capabilities: ["core-static", "ints", "records", "unions"],
      sources: [{ file: loc.file }],
      module: m,
    };
    const head = JSON.stringify({ ...env, module: null });
    return `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(m, true)}}`;
  };

  // 2. Unguarded wrong-tag unionNarrow must NOT fuse and MUST trap at runtime
  const trapMod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    records: goodMod.records!,
    unions: goodMod.unions!,
    functions: [
      {
        name: "badConsumer",
        params: [{ localId: "op", name: "op", type: opT }],
        returnType: I64,
        locals: [
          { id: "op", name: "op", type: opT, mutable: false },
          { id: "a", name: "a", type: addT, mutable: false },
        ],
        body: [
          {
            kind: "varDecl",
            localId: "a",
            init: {
              kind: "unionNarrow",
              unionId: "u_op",
              tag: 0,
              value: ref("op", opT),
              type: addT,
              loc,
            },
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "recordGet",
              obj: ref("a", addT),
              shapeId: "r_Add",
              field: "x",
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
          { id: "u", name: "u", type: opT, mutable: false },
          { id: "r", name: "r", type: I64, mutable: false },
        ],
        body: [
          { kind: "varDecl", localId: "u", init: makeWrapTag(i64(99)), loc },
          {
            kind: "varDecl",
            localId: "r",
            init: { kind: "call", callee: "badConsumer", args: [ref("u", opT)], type: I64, loc },
            loc,
          },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              args: [
                {
                  kind: "libCall",
                  fn: "int.i64ToString",
                  args: [ref("r", I64), i64(10)],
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

  const dir = mkdtempSync(join(tmpdir(), "scriptc-union-fusion-guards-"));
  try {
    const relPath = join(dir, "good");
    const rel = await buildFromIr(toText(goodMod), {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    // (10 + 25) + 7 + (3 + 4) = 49
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe("49");

    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const runInlineIr = /^define .*@sc_b?f_runInline\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(runInlineIr).not.toContain("@sc_new_r_Add");
    expect(runInlineIr).not.toContain("@sc_new_r_Tag");
    expect(runInlineIr).not.toContain("@sc_f_evalInlineNarrow");

    const sanPath = join(dir, "good-san");
    const san = await buildFromIr(toText(goodMod), {
      outPath: sanPath,
      outDir: dir,
      sanitize: true,
    });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe("49");

    const trapPath = join(dir, "trap-san");
    const trap = await buildFromIr(toText(trapMod), {
      outPath: trapPath,
      outDir: dir,
      sanitize: true,
    });
    if (!trap.ok) throw new Error(JSON.stringify(trap.diagnostics, null, 2));
    const trapRun = spawnSync(trapPath, [], { encoding: "utf8" });
    expect(trapRun.status).not.toBe(0);
    expect(trapRun.stderr).not.toContain("AddressSanitizer");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("consumers returning seqExpr with local declarations stay unfused and labeled breaks inside fused consumers rename cleanly under ASan", async () => {
  const loc = { file: "union-record-fusion-seq-label.ir.json", start: 0, end: 1 };
  const addT: IrType = { kind: "record", shapeId: "r_Add" };
  const tagT: IrType = { kind: "record", shapeId: "r_Tag" };
  const opT: IrType = { kind: "union", unionId: "u_Op" };
  const i64 = (v: number): IrExpr => ({
    kind: "numLit",
    value: v,
    spelling: String(v),
    type: I64,
    loc,
  });
  const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });

  const makeWrapAdd = (a: IrExpr, b: IrExpr): IrExpr => ({
    kind: "unionWrap",
    unionId: "u_Op",
    tag: 0,
    value: {
      kind: "recordLit",
      fields: [
        { name: "a", value: a },
        { name: "b", value: b },
      ],
      type: addT,
      loc,
    },
    type: opT,
    loc,
  });

  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "%entry",
    records: [
      {
        id: "r_Add",
        fields: [
          { name: "a", type: I64 },
          { name: "b", type: I64 },
        ],
      },
      { id: "r_Tag", fields: [{ name: "v", type: I64 }] },
    ],
    unions: [{ id: "u_Op", arms: [addT, tagT] }],
    functions: [
      {
        name: "evalSeqExpr",
        params: [{ name: "op", localId: "op", type: opT }],
        returnType: I64,
        locals: [
          { id: "op", name: "op", type: opT, mutable: false },
          { id: "tmp", name: "tmp", type: I64, mutable: false },
        ],
        body: [
          {
            kind: "if",
            cond: {
              kind: "unionIsTag",
              value: ref("op", opT),
              unionId: "u_Op",
              tag: 0,
              negated: false,
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "return",
                value: {
                  kind: "seqExpr",
                  stmts: [
                    {
                      kind: "varDecl",
                      localId: "tmp",
                      init: {
                        kind: "recordGet",
                        obj: {
                          kind: "unionNarrow",
                          value: ref("op", opT),
                          unionId: "u_Op",
                          tag: 0,
                          type: addT,
                          loc,
                        },
                        shapeId: "r_Add",
                        field: "a",
                        type: I64,
                        loc,
                      },
                      loc,
                    },
                  ],
                  result: {
                    kind: "bin",
                    op: "+",
                    left: ref("tmp", I64),
                    right: {
                      kind: "recordGet",
                      obj: {
                        kind: "unionNarrow",
                        value: ref("op", opT),
                        unionId: "u_Op",
                        tag: 0,
                        type: addT,
                        loc,
                      },
                      shapeId: "r_Add",
                      field: "b",
                      type: I64,
                      loc,
                    },
                    type: I64,
                    loc,
                  },
                  type: I64,
                  loc,
                },
                loc,
              },
            ],
            else_: null,
            loc,
          },
          {
            kind: "return",
            value: {
              kind: "recordGet",
              obj: {
                kind: "unionNarrow",
                value: ref("op", opT),
                unionId: "u_Op",
                tag: 1,
                type: tagT,
                loc,
              },
              shapeId: "r_Tag",
              field: "v",
              type: I64,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "evalLabeled",
        params: [{ name: "op", localId: "op", type: opT }],
        returnType: I64,
        locals: [
          { id: "op", name: "op", type: opT, mutable: false },
          { id: "out", name: "out", type: I64, mutable: true },
        ],
        body: [
          { kind: "varDecl", localId: "out", init: i64(0), loc },
          {
            kind: "block",
            labels: ["done"],
            body: [
              {
                kind: "if",
                cond: {
                  kind: "unionIsTag",
                  value: ref("op", opT),
                  unionId: "u_Op",
                  tag: 0,
                  negated: false,
                  type: BOOL,
                  loc,
                },
                then: [
                  {
                    kind: "assign",
                    localId: "out",
                    value: {
                      kind: "bin",
                      op: "+",
                      left: {
                        kind: "recordGet",
                        obj: {
                          kind: "unionNarrow",
                          value: ref("op", opT),
                          unionId: "u_Op",
                          tag: 0,
                          type: addT,
                          loc,
                        },
                        shapeId: "r_Add",
                        field: "a",
                        type: I64,
                        loc,
                      },
                      right: {
                        kind: "recordGet",
                        obj: {
                          kind: "unionNarrow",
                          value: ref("op", opT),
                          unionId: "u_Op",
                          tag: 0,
                          type: addT,
                          loc,
                        },
                        shapeId: "r_Add",
                        field: "b",
                        type: I64,
                        loc,
                      },
                      type: I64,
                      loc,
                    },
                    loc,
                  },
                  { kind: "break", label: "done", loc },
                ],
                else_: null,
                loc,
              },
              { kind: "assign", localId: "out", value: i64(99), loc },
            ],
            loc,
          },
          { kind: "return", value: ref("out", I64), loc },
        ],
        loc,
      },
      {
        name: "%entry",
        params: [],
        returnType: VOID,
        locals: [
          { id: "u1", name: "u1", type: opT, mutable: false },
          { id: "r1", name: "r1", type: I64, mutable: false },
          { id: "u2", name: "u2", type: opT, mutable: false },
          { id: "r2", name: "r2", type: I64, mutable: false },
        ],
        body: [
          { kind: "varDecl", localId: "u1", init: makeWrapAdd(i64(11), i64(22)), loc },
          {
            kind: "varDecl",
            localId: "r1",
            init: { kind: "call", callee: "evalSeqExpr", args: [ref("u1", opT)], type: I64, loc },
            loc,
          },
          { kind: "varDecl", localId: "u2", init: makeWrapAdd(i64(5), i64(8)), loc },
          {
            kind: "varDecl",
            localId: "r2",
            init: { kind: "call", callee: "evalLabeled", args: [ref("u2", opT)], type: I64, loc },
            loc,
          },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              args: [
                {
                  kind: "libCall",
                  fn: "int.i64ToString",
                  args: [
                    {
                      kind: "bin",
                      op: "+",
                      left: ref("r1", I64),
                      right: ref("r2", I64),
                      type: I64,
                      loc,
                    },
                    i64(10),
                  ],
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
    capabilities: ["core-static", "ints", "records", "unions"],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  const text = `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;

  const dir = mkdtempSync(join(tmpdir(), "scriptc-union-fusion-seq-"));
  try {
    const relPath = join(dir, "rel");
    const rel = await buildFromIr(text, { outPath: relPath, outDir: dir, optimization: "speed" });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe("46");

    const sanPath = join(dir, "san");
    const san = await buildFromIr(text, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe("46");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("record literals with omitted optional fields (fieldAbsent) stay unfused and preserve undefined normalization under ASan", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-union-fusion-absent-"));
  try {
    const src = join(dir, "main.ts");
    writeFileSync(
      src,
      [
        "type Op =",
        "  | { kind: 'a'; x: number; y?: number }",
        "  | { kind: 'b'; z: number };",
        "function makeOp(i: number): Op {",
        "  if ((i & 1) === 0) return { kind: 'a', x: i };",
        "  return { kind: 'b', z: i + 10 };",
        "}",
        "function evalOp(op: Op): number {",
        "  if (op.kind === 'a') {",
        "    return op.x + (op.y === undefined ? 100 : op.y);",
        "  }",
        "  return op.z;",
        "}",
        "let total = 0;",
        "for (let i = 0; i < 6; i++) {",
        "  const op = makeOp(i);",
        "  total += evalOp(op);",
        "}",
        "const direct: Op = { kind: 'a', x: 7 };",
        "total += evalOp(direct);",
        "console.log(total);",
      ].join("\n"),
    );

    const nodeOut = execFileSync(process.execPath, [src], { encoding: "utf8" });

    const relPath = join(dir, "rel");
    const rel = await compile(src, { outPath: relPath, outDir: dir, optimization: "speed" });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe(nodeOut);

    const sanPath = join(dir, "san");
    const san = await compile(src, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(nodeOut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
