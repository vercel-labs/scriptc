import { execFileSync, spawnSync } from "node:child_process";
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
  F64,
  I64,
  STRING,
  U64,
  VOID,
  type IrExpr,
  type IrModule,
  type IrStmt,
  type IrType,
} from "../src/ir/ir.js";
import { IR_VERSION, serializeModule } from "../src/ir/serialize.js";

const loc = { file: "i64-dense-loops.ir.json", start: 0, end: 1 };
const i64Lit = (n: number): IrExpr => ({
  kind: "numLit",
  value: n,
  spelling: String(n),
  type: I64,
  loc,
});
const u64Lit = (n: number): IrExpr => ({
  kind: "numLit",
  value: n,
  spelling: String(n),
  type: U64,
  loc,
});
const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });

function envelopeOf(mod: IrModule): string {
  const env: IrInputEnvelope = {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: mod.irVersion,
    runtimeAbi: { min: 55, max: 55 },
    capabilities: ["core-static", "ints", "records"],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  return `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;
}

test("i64/u64 array indices and array<i64> use the versioned dense loop fast path via @scriptc/experimental/ir", async () => {
  const arrI64: IrType = { kind: "array", elem: I64 };
  const arrU64: IrType = { kind: "array", elem: U64 };
  const arrStr: IrType = { kind: "array", elem: STRING };
  const colsRec: IrType = { kind: "record", shapeId: "Cols" };

  // sumProduct(a, b, out, n): writes out[i] = a[i] * 3 + b[i] and sums out[i]
  // using an i64 counter and i64 arrayGet/arraySet directly.
  const sumProductBody: IrStmt[] = [
    { kind: "varDecl", localId: "acc", init: i64Lit(0), loc },
    {
      kind: "for",
      init: { kind: "varDecl", localId: "i", init: i64Lit(0), loc },
      cond: { kind: "bin", op: "<", left: ref("i", I64), right: ref("n", I64), type: BOOL, loc },
      update: {
        kind: "assign",
        localId: "i",
        value: { kind: "bin", op: "+", left: ref("i", I64), right: i64Lit(1), type: I64, loc },
        loc,
      },
      body: [
        {
          kind: "varDecl",
          localId: "v",
          init: {
            kind: "bin",
            op: "+",
            left: {
              kind: "bin",
              op: "*",
              left: {
                kind: "arrayGet",
                arr: ref("a", arrI64),
                index: ref("i", I64),
                type: I64,
                loc,
              },
              right: i64Lit(3),
              type: I64,
              loc,
            },
            right: {
              kind: "arrayGet",
              arr: ref("b", arrI64),
              index: ref("i", I64),
              type: I64,
              loc,
            },
            type: I64,
            loc,
          },
          loc,
        },
        {
          kind: "arraySet",
          arr: ref("out", arrI64),
          index: ref("i", I64),
          value: ref("v", I64),
          loc,
        },
        {
          kind: "assign",
          localId: "acc",
          value: {
            kind: "bin",
            op: "+",
            left: ref("acc", I64),
            right: ref("v", I64),
            type: I64,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
    { kind: "return", value: ref("acc", I64), loc },
  ];

  // Inclusive u64 loop over array<u64> bounded by int.f64ToU64(arr.length) - 1.
  const sumInclusiveU64Body: IrStmt[] = [
    { kind: "varDecl", localId: "acc", init: u64Lit(0), loc },
    {
      kind: "varDecl",
      localId: "last",
      init: {
        kind: "bin",
        op: "-",
        left: {
          kind: "libCall",
          fn: "int.f64ToU64",
          args: [
            {
              kind: "arrIntrinsic",
              method: "length",
              receiver: ref("u", arrU64),
              args: [],
              type: F64,
              loc,
            },
          ],
          type: U64,
          loc,
        },
        right: u64Lit(1),
        type: U64,
        loc,
      },
      loc,
    },
    {
      kind: "for",
      init: { kind: "varDecl", localId: "i", init: u64Lit(0), loc },
      cond: {
        kind: "bin",
        op: "<=",
        left: ref("i", U64),
        right: ref("last", U64),
        type: BOOL,
        loc,
      },
      update: {
        kind: "assign",
        localId: "i",
        value: { kind: "bin", op: "+", left: ref("i", U64), right: u64Lit(1), type: U64, loc },
        loc,
      },
      body: [
        {
          kind: "assign",
          localId: "acc",
          value: {
            kind: "bin",
            op: "+",
            left: ref("acc", U64),
            right: {
              kind: "arrayGet",
              arr: ref("u", arrU64),
              index: ref("i", U64),
              type: U64,
              loc,
            },
            type: U64,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
    { kind: "return", value: ref("acc", U64), loc },
  ];

  // Counted while loop (`while (i < int.f64ToI64(xs.length)) { ...; i = i + 1; }`).
  const whileScaleBody: IrStmt[] = [
    { kind: "varDecl", localId: "i", init: i64Lit(0), loc },
    { kind: "varDecl", localId: "acc", init: i64Lit(0), loc },
    {
      kind: "while",
      cond: {
        kind: "bin",
        op: "<",
        left: ref("i", I64),
        right: {
          kind: "libCall",
          fn: "int.f64ToI64",
          args: [
            {
              kind: "arrIntrinsic",
              method: "length",
              receiver: ref("xs", arrI64),
              args: [],
              type: F64,
              loc,
            },
          ],
          type: I64,
          loc,
        },
        type: BOOL,
        loc,
      },
      body: [
        {
          kind: "varDecl",
          localId: "v",
          init: {
            kind: "bin",
            op: "+",
            left: {
              kind: "arrayGet",
              arr: ref("xs", arrI64),
              index: ref("i", I64),
              type: I64,
              loc,
            },
            right: ref("bias", I64),
            type: I64,
            loc,
          },
          loc,
        },
        {
          kind: "arraySet",
          arr: ref("xs", arrI64),
          index: ref("i", I64),
          value: ref("v", I64),
          loc,
        },
        {
          kind: "assign",
          localId: "acc",
          value: {
            kind: "bin",
            op: "+",
            left: ref("acc", I64),
            right: ref("v", I64),
            type: I64,
            loc,
          },
          loc,
        },
        {
          kind: "assign",
          localId: "i",
          value: { kind: "bin", op: "+", left: ref("i", I64), right: i64Lit(1), type: I64, loc },
          loc,
        },
      ],
      loc,
    },
    { kind: "return", value: ref("acc", I64), loc },
  ];

  // Record-field array while loop (`while (i < cols.a.length) { cols.a[i] += cols.b[i]; i += 1; }`).
  const recordColsBody: IrStmt[] = [
    { kind: "varDecl", localId: "i", init: i64Lit(0), loc },
    { kind: "varDecl", localId: "acc", init: i64Lit(0), loc },
    {
      kind: "while",
      cond: {
        kind: "bin",
        op: "<",
        left: ref("i", I64),
        right: {
          kind: "libCall",
          fn: "int.f64ToI64",
          args: [
            {
              kind: "arrIntrinsic",
              method: "length",
              receiver: {
                kind: "recordGet",
                obj: ref("cols", colsRec),
                shapeId: "Cols",
                field: "a",
                type: arrI64,
                loc,
              },
              args: [],
              type: F64,
              loc,
            },
          ],
          type: I64,
          loc,
        },
        type: BOOL,
        loc,
      },
      body: [
        {
          kind: "varDecl",
          localId: "v",
          init: {
            kind: "bin",
            op: "+",
            left: {
              kind: "arrayGet",
              arr: {
                kind: "recordGet",
                obj: ref("cols", colsRec),
                shapeId: "Cols",
                field: "a",
                type: arrI64,
                loc,
              },
              index: ref("i", I64),
              type: I64,
              loc,
            },
            right: {
              kind: "arrayGet",
              arr: {
                kind: "recordGet",
                obj: ref("cols", colsRec),
                shapeId: "Cols",
                field: "b",
                type: arrI64,
                loc,
              },
              index: ref("i", I64),
              type: I64,
              loc,
            },
            type: I64,
            loc,
          },
          loc,
        },
        {
          kind: "assign",
          localId: "acc",
          value: {
            kind: "bin",
            op: "+",
            left: ref("acc", I64),
            right: ref("v", I64),
            type: I64,
            loc,
          },
          loc,
        },
        {
          kind: "assign",
          localId: "i",
          value: { kind: "bin", op: "+", left: ref("i", I64), right: i64Lit(1), type: I64, loc },
          loc,
        },
      ],
      loc,
    },
    { kind: "return", value: ref("acc", I64), loc },
  ];

  // Dynamic negative start must fail the hoisted entry guard and safely run
  // the slow copy (0 iterations when n == 0, or valid iterations starting >= 0).
  const dynStartBody: IrStmt[] = [
    { kind: "varDecl", localId: "acc", init: i64Lit(0), loc },
    {
      kind: "for",
      init: { kind: "varDecl", localId: "i", init: ref("start", I64), loc },
      cond: {
        kind: "bin",
        op: "<",
        left: ref("i", I64),
        right: ref("limit", I64),
        type: BOOL,
        loc,
      },
      update: {
        kind: "assign",
        localId: "i",
        value: { kind: "bin", op: "+", left: ref("i", I64), right: i64Lit(1), type: I64, loc },
        loc,
      },
      body: [
        {
          kind: "assign",
          localId: "acc",
          value: {
            kind: "bin",
            op: "+",
            left: ref("acc", I64),
            right: {
              kind: "arrayGet",
              arr: ref("a", arrI64),
              index: ref("i", I64),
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
  ];

  const mainBody: IrStmt[] = [
    { kind: "varDecl", localId: "n", init: i64Lit(16), loc },
    {
      kind: "varDecl",
      localId: "a",
      init: { kind: "arrayLit", elems: [], type: arrI64, loc },
      loc,
    },
    {
      kind: "varDecl",
      localId: "b",
      init: { kind: "arrayLit", elems: [], type: arrI64, loc },
      loc,
    },
    {
      kind: "varDecl",
      localId: "out",
      init: { kind: "arrayLit", elems: [], type: arrI64, loc },
      loc,
    },
    {
      kind: "varDecl",
      localId: "u",
      init: { kind: "arrayLit", elems: [], type: arrU64, loc },
      loc,
    },
    // Populate a[i] = i + 1, b[i] = i * 2 - 5 (negative & positive i64 values), out[i] = 0
    {
      kind: "for",
      init: { kind: "varDecl", localId: "i", init: i64Lit(0), loc },
      cond: { kind: "bin", op: "<", left: ref("i", I64), right: ref("n", I64), type: BOOL, loc },
      update: {
        kind: "assign",
        localId: "i",
        value: { kind: "bin", op: "+", left: ref("i", I64), right: i64Lit(1), type: I64, loc },
        loc,
      },
      body: [
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "push",
            receiver: ref("a", arrI64),
            args: [{ kind: "bin", op: "+", left: ref("i", I64), right: i64Lit(1), type: I64, loc }],
            type: F64,
            loc,
          },
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "push",
            receiver: ref("b", arrI64),
            args: [
              {
                kind: "bin",
                op: "-",
                left: {
                  kind: "bin",
                  op: "*",
                  left: ref("i", I64),
                  right: i64Lit(2),
                  type: I64,
                  loc,
                },
                right: i64Lit(5),
                type: I64,
                loc,
              },
            ],
            type: F64,
            loc,
          },
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "push",
            receiver: ref("out", arrI64),
            args: [i64Lit(0)],
            type: F64,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
    // Populate u[k] = 100 + k
    {
      kind: "for",
      init: { kind: "varDecl", localId: "k", init: u64Lit(0), loc },
      cond: { kind: "bin", op: "<", left: ref("k", U64), right: u64Lit(8), type: BOOL, loc },
      update: {
        kind: "assign",
        localId: "k",
        value: { kind: "bin", op: "+", left: ref("k", U64), right: u64Lit(1), type: U64, loc },
        loc,
      },
      body: [
        {
          kind: "exprStmt",
          expr: {
            kind: "arrIntrinsic",
            method: "push",
            receiver: ref("u", arrU64),
            args: [
              { kind: "bin", op: "+", left: ref("k", U64), right: u64Lit(100), type: U64, loc },
            ],
            type: F64,
            loc,
          },
          loc,
        },
      ],
      loc,
    },
    {
      kind: "varDecl",
      localId: "r1",
      init: {
        kind: "call",
        callee: "sumProduct",
        args: [ref("a", arrI64), ref("b", arrI64), ref("out", arrI64), ref("n", I64)],
        type: I64,
        loc,
      },
      loc,
    },
    {
      kind: "varDecl",
      localId: "r2",
      init: {
        kind: "call",
        callee: "sumInclusiveU64",
        args: [ref("u", arrU64)],
        type: U64,
        loc,
      },
      loc,
    },
    {
      kind: "varDecl",
      localId: "r3",
      init: {
        kind: "call",
        callee: "dynStart",
        args: [ref("out", arrI64), i64Lit(4), i64Lit(8)],
        type: I64,
        loc,
      },
      loc,
    },
    // Empty loop with negative start and negative limit (must take slow path and return 0)
    {
      kind: "varDecl",
      localId: "r4",
      init: {
        kind: "call",
        callee: "dynStart",
        args: [ref("out", arrI64), i64Lit(-3), i64Lit(-3)],
        type: I64,
        loc,
      },
      loc,
    },
    {
      kind: "varDecl",
      localId: "r5",
      init: {
        kind: "call",
        callee: "whileScale",
        args: [ref("out", arrI64), i64Lit(1)],
        type: I64,
        loc,
      },
      loc,
    },
    {
      kind: "varDecl",
      localId: "r6",
      init: {
        kind: "call",
        callee: "recordCols",
        args: [
          {
            kind: "recordLit",
            fields: [
              { name: "a", value: ref("a", arrI64) },
              { name: "b", value: ref("b", arrI64) },
            ],
            type: colsRec,
            loc,
          },
        ],
        type: I64,
        loc,
      },
      loc,
    },
    // Borrowed ref-element read from array<string> with an i64 index
    {
      kind: "varDecl",
      localId: "strs",
      init: {
        kind: "arrayLit",
        elems: [
          { kind: "strLit", value: "alpha", type: STRING, loc },
          { kind: "strLit", value: "beta", type: STRING, loc },
        ],
        type: arrStr,
        loc,
      },
      loc,
    },
    {
      kind: "varDecl",
      localId: "s1",
      init: { kind: "arrayGet", arr: ref("strs", arrStr), index: i64Lit(1), type: STRING, loc },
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
            left: {
              kind: "strConcat",
              left: {
                kind: "libCall",
                fn: "int.i64ToString",
                args: [ref("r1", I64), i64Lit(10)],
                type: STRING,
                loc,
              },
              right: { kind: "strLit", value: ",", type: STRING, loc },
              type: STRING,
              loc,
            },
            right: {
              kind: "strConcat",
              left: {
                kind: "strConcat",
                left: {
                  kind: "libCall",
                  fn: "int.u64ToString",
                  args: [ref("r2", U64), i64Lit(10)],
                  type: STRING,
                  loc,
                },
                right: { kind: "strLit", value: ",", type: STRING, loc },
                type: STRING,
                loc,
              },
              right: {
                kind: "strConcat",
                left: {
                  kind: "strConcat",
                  left: {
                    kind: "libCall",
                    fn: "int.i64ToString",
                    args: [ref("r3", I64), i64Lit(10)],
                    type: STRING,
                    loc,
                  },
                  right: { kind: "strLit", value: ",", type: STRING, loc },
                  type: STRING,
                  loc,
                },
                right: {
                  kind: "strConcat",
                  left: {
                    kind: "strConcat",
                    left: {
                      kind: "libCall",
                      fn: "int.i64ToString",
                      args: [ref("r4", I64), i64Lit(10)],
                      type: STRING,
                      loc,
                    },
                    right: { kind: "strLit", value: ",", type: STRING, loc },
                    type: STRING,
                    loc,
                  },
                  right: {
                    kind: "strConcat",
                    left: {
                      kind: "strConcat",
                      left: {
                        kind: "libCall",
                        fn: "int.i64ToString",
                        args: [ref("r5", I64), i64Lit(10)],
                        type: STRING,
                        loc,
                      },
                      right: { kind: "strLit", value: ",", type: STRING, loc },
                      type: STRING,
                      loc,
                    },
                    right: {
                      kind: "strConcat",
                      left: {
                        kind: "strConcat",
                        left: {
                          kind: "libCall",
                          fn: "int.i64ToString",
                          args: [ref("r6", I64), i64Lit(10)],
                          type: STRING,
                          loc,
                        },
                        right: { kind: "strLit", value: ",", type: STRING, loc },
                        type: STRING,
                        loc,
                      },
                      right: {
                        kind: "strConcat",
                        left: ref("s1", STRING),
                        right: { kind: "strLit", value: "\n", type: STRING, loc },
                        type: STRING,
                        loc,
                      },
                      type: STRING,
                      loc,
                    },
                    type: STRING,
                    loc,
                  },
                  type: STRING,
                  loc,
                },
                type: STRING,
                loc,
              },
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
  ];

  const mod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    records: [
      {
        id: "Cols",
        fields: [
          { name: "a", type: arrI64 },
          { name: "b", type: arrI64 },
        ],
      },
    ],
    functions: [
      {
        name: "sumProduct",
        params: [
          { localId: "a", name: "a", type: arrI64 },
          { localId: "b", name: "b", type: arrI64 },
          { localId: "out", name: "out", type: arrI64 },
          { localId: "n", name: "n", type: I64 },
        ],
        returnType: I64,
        locals: [
          { id: "a", name: "a", type: arrI64, mutable: false },
          { id: "b", name: "b", type: arrI64, mutable: false },
          { id: "out", name: "out", type: arrI64, mutable: false },
          { id: "n", name: "n", type: I64, mutable: false },
          { id: "acc", name: "acc", type: I64, mutable: true },
          { id: "i", name: "i", type: I64, mutable: true },
          { id: "v", name: "v", type: I64, mutable: false },
        ],
        body: sumProductBody,
        loc,
      },
      {
        name: "sumInclusiveU64",
        params: [{ localId: "u", name: "u", type: arrU64 }],
        returnType: U64,
        locals: [
          { id: "u", name: "u", type: arrU64, mutable: false },
          { id: "acc", name: "acc", type: U64, mutable: true },
          { id: "last", name: "last", type: U64, mutable: false },
          { id: "i", name: "i", type: U64, mutable: true },
        ],
        body: sumInclusiveU64Body,
        loc,
      },
      {
        name: "dynStart",
        params: [
          { localId: "a", name: "a", type: arrI64 },
          { localId: "start", name: "start", type: I64 },
          { localId: "limit", name: "limit", type: I64 },
        ],
        returnType: I64,
        locals: [
          { id: "a", name: "a", type: arrI64, mutable: false },
          { id: "start", name: "start", type: I64, mutable: false },
          { id: "limit", name: "limit", type: I64, mutable: false },
          { id: "acc", name: "acc", type: I64, mutable: true },
          { id: "i", name: "i", type: I64, mutable: true },
        ],
        body: dynStartBody,
        loc,
      },
      {
        name: "whileScale",
        params: [
          { localId: "xs", name: "xs", type: arrI64 },
          { localId: "bias", name: "bias", type: I64 },
        ],
        returnType: I64,
        locals: [
          { id: "xs", name: "xs", type: arrI64, mutable: false },
          { id: "bias", name: "bias", type: I64, mutable: false },
          { id: "i", name: "i", type: I64, mutable: true },
          { id: "acc", name: "acc", type: I64, mutable: true },
          { id: "v", name: "v", type: I64, mutable: false },
        ],
        body: whileScaleBody,
        loc,
      },
      {
        name: "recordCols",
        params: [{ localId: "cols", name: "cols", type: colsRec }],
        returnType: I64,
        locals: [
          { id: "cols", name: "cols", type: colsRec, mutable: false },
          { id: "i", name: "i", type: I64, mutable: true },
          { id: "acc", name: "acc", type: I64, mutable: true },
          { id: "v", name: "v", type: I64, mutable: false },
        ],
        body: recordColsBody,
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [
          { id: "n", name: "n", type: I64, mutable: false },
          { id: "a", name: "a", type: arrI64, mutable: false },
          { id: "b", name: "b", type: arrI64, mutable: false },
          { id: "out", name: "out", type: arrI64, mutable: false },
          { id: "u", name: "u", type: arrU64, mutable: false },
          { id: "i", name: "i", type: I64, mutable: true },
          { id: "k", name: "k", type: U64, mutable: true },
          { id: "r1", name: "r1", type: I64, mutable: false },
          { id: "r2", name: "r2", type: U64, mutable: false },
          { id: "r3", name: "r3", type: I64, mutable: false },
          { id: "r4", name: "r4", type: I64, mutable: false },
          { id: "r5", name: "r5", type: I64, mutable: false },
          { id: "r6", name: "r6", type: I64, mutable: false },
          { id: "strs", name: "strs", type: arrStr, mutable: false },
          { id: "s1", name: "s1", type: STRING, mutable: false },
        ],
        body: mainBody,
        loc,
      },
    ],
  };

  // Expected exact arithmetic:
  // out[i] = 3*(i+1) + (2*i - 5) = 5*i - 2 for i = 0..15
  // r1 = sum_{i=0..15}(5*i - 2) = 5*120 - 32 = 568
  // r2 = sum_{k=0..7}(100 + k) = 800 + 28 = 828
  // r3 = sum_{i=4..7}(5*i - 2) = 18 + 23 + 28 + 33 = 102
  // r4 = 0
  // r5 = sum_{i=0..15}(out[i] + 1) = 568 + 16 = 584
  // r6 = sum_{i=0..15}((i+1) + (2*i - 5)) = sum(3*i - 4) = 3*120 - 64 = 296
  const expected = "568,828,102,0,584,296,beta\n";

  const dir = mkdtempSync(join(tmpdir(), "scriptc-i64-dense-"));
  try {
    const text = envelopeOf(mod);
    const outPath = join(dir, "i64-dense");
    const built = await buildFromIr(text, {
      outPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    expect(built.ok, built.ok ? "" : JSON.stringify(built.diagnostics)).toBe(true);
    if (!built.ok) return;

    // Verify LLVM IR emits the versioned dense fast loop for sumProduct.
    const llvm = readFileSync(built.llvmPath!, "utf8");
    const sumFn = /^define .*@sc_bf_sumProduct\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    const fastMatch = /dense\.loop\.fast\d+:/.exec(sumFn);
    expect(fastMatch).not.toBeNull();
    // In the fast loop copy, the proven i64 index skips fptosi/sitofp and takes
    // the direct hole-free prefix branch unconditionally.
    const fastSlice = sumFn.slice(fastMatch!.index);
    expect(fastSlice).not.toContain("fptosi double");
    expect(fastSlice).toMatch(/br i1 true, label %arr\.get\.value\d+/);
    expect(fastSlice).toMatch(/br i1 true, label %arr\.set\.filled\d+/);

    const whileFn = /^define .*@sc_bf_whileScale\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(/dense\.loop\.fast\d+:/.exec(whileFn)).not.toBeNull();
    expect(whileFn.slice(/dense\.loop\.fast\d+:/.exec(whileFn)!.index)).toMatch(
      /br i1 true, label %arr\.get\.value\d+/,
    );

    const recFn = /^define .*@sc_bf_recordCols\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(/dense\.loop\.fast\d+:/.exec(recFn)).not.toBeNull();
    expect(recFn.slice(/dense\.loop\.fast\d+:/.exec(recFn)!.index)).toMatch(
      /br i1 true, label %arr\.get\.value\d+/,
    );

    expect(execFileSync(built.path, [], { encoding: "utf8" })).toBe(expected);

    // Sanitized build (ASan + runtime RC audit).
    const sanOut = join(dir, "i64-dense-san");
    const sanBuilt = await buildFromIr(text, { outPath: sanOut, outDir: dir, sanitize: true });
    expect(sanBuilt.ok, sanBuilt.ok ? "" : JSON.stringify(sanBuilt.diagnostics)).toBe(true);
    if (!sanBuilt.ok) return;
    expect(execFileSync(sanBuilt.path, [], { encoding: "utf8" })).toBe(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects i64/u64 numLit whose value and spelling disagree", async () => {
  const arrI64: IrType = { kind: "array", elem: I64 };
  const dir = mkdtempSync(join(tmpdir(), "scriptc-i64-lit-mismatch-"));
  try {
    const mod: IrModule = {
      irVersion: IR_VERSION,
      sourceFile: loc.file,
      entry: "main",
      functions: [
        {
          name: "main",
          params: [],
          returnType: VOID,
          locals: [
            { id: "a", name: "a", type: arrI64, mutable: false },
            { id: "x", name: "x", type: I64, mutable: false },
          ],
          body: [
            {
              kind: "varDecl",
              localId: "a",
              init: { kind: "arrayLit", elems: [i64Lit(1), i64Lit(2)], type: arrI64, loc },
              loc,
            },
            {
              kind: "varDecl",
              localId: "x",
              init: {
                kind: "arrayGet",
                arr: ref("a", arrI64),
                index: { kind: "numLit", value: 0, spelling: "100000", type: I64, loc },
                type: I64,
                loc,
              },
              loc,
            },
          ],
          loc,
        },
      ],
    };
    const res = await buildFromIr(envelopeOf(mod), {
      outPath: join(dir, "bad-lit"),
      outDir: dir,
      sanitize: true,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.diagnostics.some((d) => d.message.includes("disagrees with spelling"))).toBe(true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("recordKeySet replacing a field array mid-loop disables dense loop versioning and traps cleanly under ASan", async () => {
  const arrI64: IrType = { kind: "array", elem: I64 };
  const colsRec: IrType = { kind: "record", shapeId: "Cols" };
  const dir = mkdtempSync(join(tmpdir(), "scriptc-i64-keyset-"));
  try {
    const mod: IrModule = {
      irVersion: IR_VERSION,
      sourceFile: loc.file,
      entry: "main",
      records: [{ id: "Cols", fields: [{ name: "a", type: arrI64 }], indexValue: arrI64 }],
      functions: [
        {
          name: "rebindField",
          params: [
            { localId: "c", name: "c", type: colsRec },
            { localId: "small", name: "small", type: arrI64 },
            { localId: "n", name: "n", type: I64 },
          ],
          returnType: I64,
          locals: [
            { id: "c", name: "c", type: colsRec, mutable: false },
            { id: "small", name: "small", type: arrI64, mutable: false },
            { id: "n", name: "n", type: I64, mutable: false },
            { id: "acc", name: "acc", type: I64, mutable: true },
            { id: "i", name: "i", type: I64, mutable: true },
          ],
          body: [
            { kind: "varDecl", localId: "acc", init: i64Lit(0), loc },
            {
              kind: "for",
              init: { kind: "varDecl", localId: "i", init: i64Lit(0), loc },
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
                value: {
                  kind: "bin",
                  op: "+",
                  left: ref("i", I64),
                  right: i64Lit(1),
                  type: I64,
                  loc,
                },
                loc,
              },
              body: [
                {
                  kind: "recordKeySet",
                  obj: ref("c", colsRec),
                  shapeId: "Cols",
                  key: { kind: "strLit", value: "a", type: STRING, loc },
                  value: ref("small", arrI64),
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
                      kind: "arrayGet",
                      arr: {
                        kind: "recordGet",
                        obj: ref("c", colsRec),
                        shapeId: "Cols",
                        field: "a",
                        type: arrI64,
                        loc,
                      },
                      index: ref("i", I64),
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
          locals: [
            { id: "big", name: "big", type: arrI64, mutable: false },
            { id: "small", name: "small", type: arrI64, mutable: false },
            { id: "c", name: "c", type: colsRec, mutable: false },
            { id: "out", name: "out", type: I64, mutable: false },
          ],
          body: [
            {
              kind: "varDecl",
              localId: "big",
              init: {
                kind: "arrayLit",
                elems: Array.from({ length: 64 }, (_, k) => i64Lit(k)),
                type: arrI64,
                loc,
              },
              loc,
            },
            {
              kind: "varDecl",
              localId: "small",
              init: { kind: "arrayLit", elems: [i64Lit(7)], type: arrI64, loc },
              loc,
            },
            {
              kind: "varDecl",
              localId: "c",
              init: {
                kind: "recordLit",
                fields: [{ name: "a", value: ref("big", arrI64) }],
                type: colsRec,
                loc,
              },
              loc,
            },
            {
              kind: "varDecl",
              localId: "out",
              init: {
                kind: "call",
                callee: "rebindField",
                args: [ref("c", colsRec), ref("small", arrI64), i64Lit(64)],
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
                    args: [ref("out", I64), i64Lit(10)],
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
    const built = await buildFromIr(envelopeOf(mod), {
      outPath: join(dir, "keyset-san"),
      outDir: dir,
      sanitize: true,
      keepLlvm: true,
    });
    expect(built.ok, built.ok ? "" : JSON.stringify(built.diagnostics)).toBe(true);
    if (!built.ok) return;

    const llvm = readFileSync(built.llvmPath!, "utf8");
    const fnIr = /^define .*@sc_bf_rebindField\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(fnIr).not.toContain("dense.loop.fast");

    const run = spawnSync(built.path, [], { encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).not.toContain("AddressSanitizer");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("mutating the limit array via push mid-loop disables dense loop versioning and traps cleanly under ASan", async () => {
  const arrI64: IrType = { kind: "array", elem: I64 };
  const dir = mkdtempSync(join(tmpdir(), "scriptc-i64-lim-grow-"));
  try {
    const mod: IrModule = {
      irVersion: IR_VERSION,
      sourceFile: loc.file,
      entry: "main",
      functions: [
        {
          name: "growLimit",
          params: [{ localId: "a", name: "a", type: arrI64 }],
          returnType: I64,
          locals: [
            { id: "a", name: "a", type: arrI64, mutable: false },
            { id: "lim", name: "lim", type: arrI64, mutable: false },
            { id: "acc", name: "acc", type: I64, mutable: true },
            { id: "i", name: "i", type: I64, mutable: true },
          ],
          body: [
            {
              kind: "varDecl",
              localId: "lim",
              init: {
                kind: "arrayLit",
                elems: [i64Lit(1), i64Lit(2), i64Lit(3), i64Lit(4)],
                type: arrI64,
                loc,
              },
              loc,
            },
            { kind: "varDecl", localId: "acc", init: i64Lit(0), loc },
            {
              kind: "for",
              init: { kind: "varDecl", localId: "i", init: i64Lit(0), loc },
              cond: {
                kind: "bin",
                op: "<",
                left: ref("i", I64),
                right: {
                  kind: "libCall",
                  fn: "int.f64ToI64",
                  args: [
                    {
                      kind: "arrIntrinsic",
                      method: "length",
                      receiver: ref("lim", arrI64),
                      args: [],
                      type: F64,
                      loc,
                    },
                  ],
                  type: I64,
                  loc,
                },
                type: BOOL,
                loc,
              },
              update: {
                kind: "assign",
                localId: "i",
                value: {
                  kind: "bin",
                  op: "+",
                  left: ref("i", I64),
                  right: i64Lit(1),
                  type: I64,
                  loc,
                },
                loc,
              },
              body: [
                {
                  kind: "assign",
                  localId: "acc",
                  value: {
                    kind: "bin",
                    op: "+",
                    left: ref("acc", I64),
                    right: {
                      kind: "arrayGet",
                      arr: ref("a", arrI64),
                      index: ref("i", I64),
                      type: I64,
                      loc,
                    },
                    type: I64,
                    loc,
                  },
                  loc,
                },
                {
                  kind: "if",
                  cond: {
                    kind: "bin",
                    op: "<",
                    left: ref("i", I64),
                    right: i64Lit(64),
                    type: BOOL,
                    loc,
                  },
                  then: [
                    {
                      kind: "exprStmt",
                      expr: {
                        kind: "arrIntrinsic",
                        method: "push",
                        receiver: ref("lim", arrI64),
                        args: [i64Lit(99)],
                        type: F64,
                        loc,
                      },
                      loc,
                    },
                  ],
                  else_: null,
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
          locals: [
            { id: "a", name: "a", type: arrI64, mutable: false },
            { id: "out", name: "out", type: I64, mutable: false },
          ],
          body: [
            {
              kind: "varDecl",
              localId: "a",
              init: {
                kind: "arrayLit",
                elems: [i64Lit(10), i64Lit(20), i64Lit(30), i64Lit(40)],
                type: arrI64,
                loc,
              },
              loc,
            },
            {
              kind: "varDecl",
              localId: "out",
              init: { kind: "call", callee: "growLimit", args: [ref("a", arrI64)], type: I64, loc },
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
                    args: [ref("out", I64), i64Lit(10)],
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
    const built = await buildFromIr(envelopeOf(mod), {
      outPath: join(dir, "lim-grow-san"),
      outDir: dir,
      sanitize: true,
      keepLlvm: true,
    });
    expect(built.ok, built.ok ? "" : JSON.stringify(built.diagnostics)).toBe(true);
    if (!built.ok) return;

    const llvm = readFileSync(built.llvmPath!, "utf8");
    const fnIr = /^define .*@sc_bf_growLimit\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(fnIr).not.toContain("dense.loop.fast");

    const run = spawnSync(built.path, [], { encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).not.toContain("AddressSanitizer");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("offset bound with aliased store disables dense loop versioning and passes cleanly under ASan", async () => {
  const arrI64: IrType = { kind: "array", elem: I64 };
  const dir = mkdtempSync(join(tmpdir(), "scriptc-i64-offset-grow-"));
  try {
    const mod: IrModule = {
      irVersion: IR_VERSION,
      sourceFile: loc.file,
      entry: "main",
      functions: [
        {
          name: "offsetGrow",
          params: [
            { localId: "a", name: "a", type: arrI64 },
            { localId: "c", name: "c", type: arrI64 },
            { localId: "b", name: "b", type: arrI64 },
          ],
          returnType: I64,
          locals: [
            { id: "a", name: "a", type: arrI64, mutable: false },
            { id: "c", name: "c", type: arrI64, mutable: true },
            { id: "b", name: "b", type: arrI64, mutable: false },
            { id: "i", name: "i", type: I64, mutable: true },
            { id: "sum", name: "sum", type: I64, mutable: true },
          ],
          body: [
            { kind: "varDecl", localId: "sum", init: i64Lit(0), loc },
            {
              kind: "for",
              init: { kind: "varDecl", localId: "i", init: i64Lit(0), loc },
              cond: {
                kind: "bin",
                op: "<",
                left: ref("i", I64),
                right: {
                  kind: "bin",
                  op: "+",
                  left: {
                    kind: "libCall",
                    fn: "int.f64ToI64",
                    args: [
                      {
                        kind: "arrIntrinsic",
                        method: "length",
                        receiver: ref("a", arrI64),
                        args: [],
                        type: F64,
                        loc,
                      },
                    ],
                    type: I64,
                    loc,
                  },
                  right: i64Lit(2),
                  type: I64,
                  loc,
                },
                type: BOOL,
                loc,
              },
              update: {
                kind: "assign",
                localId: "i",
                value: {
                  kind: "bin",
                  op: "+",
                  left: ref("i", I64),
                  right: i64Lit(1),
                  type: I64,
                  loc,
                },
                loc,
              },
              body: [
                { kind: "assign", localId: "c", value: ref("c", arrI64), loc },
                {
                  kind: "if",
                  cond: {
                    kind: "bin",
                    op: "<",
                    left: ref("i", I64),
                    right: i64Lit(64),
                    type: BOOL,
                    loc,
                  },
                  then: [
                    {
                      kind: "arraySet",
                      arr: ref("c", arrI64),
                      index: ref("i", I64),
                      value: i64Lit(1),
                      loc,
                    },
                  ],
                  else_: null,
                  loc,
                },
                {
                  kind: "assign",
                  localId: "sum",
                  value: {
                    kind: "bin",
                    op: "+",
                    left: ref("sum", I64),
                    right: {
                      kind: "arrayGet",
                      arr: ref("b", arrI64),
                      index: ref("i", I64),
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
            { kind: "return", value: ref("sum", I64), loc },
          ],
          loc,
        },
        {
          name: "main",
          params: [],
          returnType: VOID,
          locals: [
            { id: "a", name: "a", type: arrI64, mutable: false },
            { id: "b", name: "b", type: arrI64, mutable: false },
          ],
          body: [
            {
              kind: "varDecl",
              localId: "a",
              init: {
                kind: "arrayLit",
                elems: [i64Lit(1), i64Lit(2), i64Lit(3), i64Lit(4), i64Lit(5), i64Lit(6)],
                type: arrI64,
                loc,
              },
              loc,
            },
            {
              kind: "varDecl",
              localId: "b",
              init: {
                kind: "arrayLit",
                elems: [
                  i64Lit(1),
                  i64Lit(2),
                  i64Lit(3),
                  i64Lit(4),
                  i64Lit(5),
                  i64Lit(6),
                  i64Lit(7),
                  i64Lit(8),
                ],
                type: arrI64,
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
                    args: [
                      {
                        kind: "call",
                        callee: "offsetGrow",
                        args: [ref("a", arrI64), ref("a", arrI64), ref("b", arrI64)],
                        type: I64,
                        loc,
                      },
                      i64Lit(10),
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
    const built = await buildFromIr(envelopeOf(mod), {
      outPath: join(dir, "offset-grow-san"),
      outDir: dir,
      sanitize: true,
      keepLlvm: true,
    });
    expect(built.ok, built.ok ? "" : JSON.stringify(built.diagnostics)).toBe(true);
    if (!built.ok) return;

    const llvm = readFileSync(built.llvmPath!, "utf8");
    const fnIr = /^define .*@sc_bf_offsetGrow\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(fnIr).not.toContain("dense.loop.fast");

    const run = spawnSync(built.path, [], { encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).not.toContain("AddressSanitizer");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("conditional store receiver aliasing bound array disables dense loop versioning and passes cleanly under ASan", async () => {
  const arrI64: IrType = { kind: "array", elem: I64 };
  const recT: IrType = { kind: "record", shapeId: "Pair" };
  const rA: IrExpr = {
    kind: "recordGet",
    obj: ref("r", recT),
    shapeId: "Pair",
    field: "a",
    type: arrI64,
    loc,
  };
  const rB: IrExpr = {
    kind: "recordGet",
    obj: ref("r", recT),
    shapeId: "Pair",
    field: "b",
    type: arrI64,
    loc,
  };
  const dir = mkdtempSync(join(tmpdir(), "scriptc-i64-cond-grow-"));
  try {
    const mod: IrModule = {
      irVersion: IR_VERSION,
      sourceFile: loc.file,
      entry: "main",
      records: [
        {
          id: "Pair",
          fields: [
            { name: "a", type: arrI64 },
            { name: "b", type: arrI64 },
          ],
        },
      ],
      functions: [
        {
          name: "condReceiverGrow",
          params: [{ localId: "r", name: "r", type: recT }],
          returnType: I64,
          locals: [
            { id: "r", name: "r", type: recT, mutable: false },
            { id: "i", name: "i", type: I64, mutable: true },
            { id: "sum", name: "sum", type: I64, mutable: true },
          ],
          body: [
            { kind: "varDecl", localId: "sum", init: i64Lit(0), loc },
            {
              kind: "for",
              init: { kind: "varDecl", localId: "i", init: i64Lit(0), loc },
              cond: {
                kind: "bin",
                op: "<=",
                left: ref("i", I64),
                right: {
                  kind: "libCall",
                  fn: "int.f64ToI64",
                  args: [
                    {
                      kind: "arrIntrinsic",
                      method: "length",
                      receiver: rA,
                      args: [],
                      type: F64,
                      loc,
                    },
                  ],
                  type: I64,
                  loc,
                },
                type: BOOL,
                loc,
              },
              update: {
                kind: "assign",
                localId: "i",
                value: {
                  kind: "bin",
                  op: "+",
                  left: ref("i", I64),
                  right: i64Lit(1),
                  type: I64,
                  loc,
                },
                loc,
              },
              body: [
                {
                  kind: "arraySet",
                  arr: {
                    kind: "ternary",
                    cond: {
                      kind: "bin",
                      op: "<",
                      left: ref("i", I64),
                      right: i64Lit(64),
                      type: BOOL,
                      loc,
                    },
                    then: rA,
                    else_: rB,
                    type: arrI64,
                    loc,
                  },
                  index: ref("i", I64),
                  value: i64Lit(1),
                  loc,
                },
                {
                  kind: "assign",
                  localId: "sum",
                  value: {
                    kind: "bin",
                    op: "+",
                    left: ref("sum", I64),
                    right: {
                      kind: "arrayGet",
                      arr: rB,
                      index: ref("i", I64),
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
            { kind: "return", value: ref("sum", I64), loc },
          ],
          loc,
        },
        {
          name: "main",
          params: [],
          returnType: VOID,
          locals: [{ id: "r", name: "r", type: recT, mutable: false }],
          body: [
            {
              kind: "varDecl",
              localId: "r",
              init: {
                kind: "recordLit",
                type: recT,
                loc,
                fields: [
                  {
                    name: "a",
                    value: {
                      kind: "arrayLit",
                      elems: [
                        i64Lit(1),
                        i64Lit(2),
                        i64Lit(3),
                        i64Lit(4),
                        i64Lit(5),
                        i64Lit(6),
                        i64Lit(7),
                      ],
                      type: arrI64,
                      loc,
                    },
                  },
                  {
                    name: "b",
                    value: {
                      kind: "arrayLit",
                      elems: [
                        i64Lit(1),
                        i64Lit(2),
                        i64Lit(3),
                        i64Lit(4),
                        i64Lit(5),
                        i64Lit(6),
                        i64Lit(7),
                        i64Lit(8),
                      ],
                      type: arrI64,
                      loc,
                    },
                  },
                ],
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
                    args: [
                      {
                        kind: "call",
                        callee: "condReceiverGrow",
                        args: [ref("r", recT)],
                        type: I64,
                        loc,
                      },
                      i64Lit(10),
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
    const built = await buildFromIr(envelopeOf(mod), {
      outPath: join(dir, "cond-grow-san"),
      outDir: dir,
      sanitize: true,
      keepLlvm: true,
    });
    expect(built.ok, built.ok ? "" : JSON.stringify(built.diagnostics)).toBe(true);
    if (!built.ok) return;

    const llvm = readFileSync(built.llvmPath!, "utf8");
    const fnIr = /^define .*@sc_bf_condReceiverGrow\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(fnIr).not.toContain("dense.loop.fast");

    const run = spawnSync(built.path, [], { encoding: "utf8" });
    expect(run.status).not.toBe(0);
    expect(run.stderr).not.toContain("AddressSanitizer");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
