import { execFileSync } from "node:child_process";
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
import {
  BOOL,
  F64,
  I64,
  STRING,
  VOID,
  type IrExpr,
  type IrModule,
  type IrStmt,
  type IrType,
} from "../src/ir/ir.js";
import { IR_VERSION, serializeModule } from "../src/ir/serialize.js";

const loc = { file: "native-int-string-fastpaths.ir.json", start: 0, end: 1 };
const arrF64: IrType = { kind: "array", elem: F64 };
const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
const i64 = (n: number | bigint): IrExpr => ({
  kind: "numLit",
  value: Number(n),
  spelling: String(n),
  type: I64,
  loc,
});
const f64 = (n: number): IrExpr => ({ kind: "numLit", value: n, type: F64, loc });
const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
const i64ToStr = (x: IrExpr): IrExpr => ({
  kind: "libCall",
  fn: "int.i64ToString",
  args: [x, i64(10)],
  type: STRING,
  loc,
});
const concat = (...parts: IrExpr[]): IrExpr =>
  parts.reduce((left, right) => ({ kind: "strConcat", left, right, type: STRING, loc }));

function envelopeOf(mod: IrModule): string {
  const env: IrInputEnvelope = {
    format: IR_ENVELOPE_FORMAT,
    formatVersion: IR_ENVELOPE_VERSION,
    irVersion: mod.irVersion,
    runtimeAbi: { min: 55, max: 55 },
    capabilities: ["core-static", "ints"],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  return `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;
}

test("i64 arr.length, str.length, str.charCodeAt, and String.fromCharCode bypass double round-trips while matching edge cases", async () => {
  const inspectBody: IrStmt[] = [
    {
      kind: "varDecl",
      localId: "slen",
      init: {
        kind: "libCall",
        fn: "int.f64ToI64",
        args: [
          {
            kind: "strIntrinsic",
            method: "length",
            receiver: ref("s", STRING),
            args: [],
            type: F64,
            loc,
          },
        ],
        type: I64,
        loc,
      },
      loc,
    },
    {
      kind: "varDecl",
      localId: "alen",
      init: {
        kind: "libCall",
        fn: "int.f64ToI64",
        args: [
          {
            kind: "arrIntrinsic",
            method: "length",
            receiver: ref("a", arrF64),
            args: [],
            type: F64,
            loc,
          },
        ],
        type: I64,
        loc,
      },
      loc,
    },
    {
      kind: "varDecl",
      localId: "code",
      init: {
        kind: "libCall",
        fn: "int.f64ToI64",
        args: [
          {
            kind: "strIntrinsic",
            method: "charCodeAt",
            receiver: ref("s", STRING),
            args: [
              {
                kind: "libCall",
                fn: "int.i64ToF64",
                args: [ref("idx", I64)],
                type: F64,
                loc,
              },
            ],
            type: F64,
            loc,
          },
        ],
        type: I64,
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
          kind: "bin",
          op: "+",
          left: {
            kind: "bin",
            op: "*",
            left: ref("slen", I64),
            right: i64(100000),
            type: I64,
            loc,
          },
          right: {
            kind: "bin",
            op: "*",
            left: ref("alen", I64),
            right: i64(10000),
            type: I64,
            loc,
          },
          type: I64,
          loc,
        },
        right: ref("code", I64),
        type: I64,
        loc,
      },
      loc,
    },
  ];

  const fromCodeExpr = (n: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "string.fromCharCode",
    args: [
      {
        kind: "arrayLit",
        elems: [{ kind: "libCall", fn: "int.i64ToF64", args: [n], type: F64, loc }],
        type: arrF64,
        loc,
      },
    ],
    type: STRING,
    loc,
  });

  const mod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "inspect",
        params: [
          { localId: "s", name: "s", type: STRING },
          { localId: "a", name: "a", type: arrF64 },
          { localId: "idx", name: "idx", type: I64 },
        ],
        returnType: I64,
        locals: [
          { id: "s", name: "s", type: STRING, mutable: false },
          { id: "a", name: "a", type: arrF64, mutable: false },
          { id: "idx", name: "idx", type: I64, mutable: false },
          { id: "slen", name: "slen", type: I64, mutable: false },
          { id: "alen", name: "alen", type: I64, mutable: false },
          { id: "code", name: "code", type: I64, mutable: false },
        ],
        body: inspectBody,
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [{ id: "xs", name: "xs", type: arrF64, mutable: false }],
        body: [
          {
            kind: "varDecl",
            localId: "xs",
            init: { kind: "arrayLit", elems: [f64(1), f64(2), f64(3)], type: arrF64, loc },
            loc,
          },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              args: [
                concat(
                  // ASCII in-bounds: len=5, arr=3, 'B'=66 -> 530066
                  i64ToStr({
                    kind: "call",
                    callee: "inspect",
                    args: [str("ABCDE"), ref("xs", arrF64), i64(1)],
                    type: I64,
                    loc,
                  }),
                  str(","),
                  // ASCII negative index -> NaN -> 0: 530000
                  i64ToStr({
                    kind: "call",
                    callee: "inspect",
                    args: [str("ABCDE"), ref("xs", arrF64), i64(-1)],
                    type: I64,
                    loc,
                  }),
                  str(","),
                  // ASCII OOB index -> NaN -> 0: 530000
                  i64ToStr({
                    kind: "call",
                    callee: "inspect",
                    args: [str("ABCDE"), ref("xs", arrF64), i64(9)],
                    type: I64,
                    loc,
                  }),
                  str(","),
                  // Surrogate pair "😀" (UTF-16 length 2, high surrogate 0xD83D=55357, low 0xDE00=56832)
                  i64ToStr({
                    kind: "call",
                    callee: "inspect",
                    args: [str("😀"), ref("xs", arrF64), i64(0)],
                    type: I64,
                    loc,
                  }),
                  str(","),
                  i64ToStr({
                    kind: "call",
                    callee: "inspect",
                    args: [str("😀"), ref("xs", arrF64), i64(1)],
                    type: I64,
                    loc,
                  }),
                  str(","),
                  // String.fromCharCode: ASCII 'A'(65), non-ASCII 'é'(233), wrapped 65601 ('A'), negative -65471 ('A')
                  fromCodeExpr(i64(65)),
                  fromCodeExpr(i64(233)),
                  fromCodeExpr(i64(65601)),
                  fromCodeExpr(i64(-65471)),
                  str("\n"),
                ),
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

  const dir = mkdtempSync(join(tmpdir(), "scriptc-int-str-fast-"));
  try {
    const relPath = join(dir, "rel");
    const rel = await buildFromIr(envelopeOf(mod), {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));

    const expected = "530066,530000,530000,285357,286832,AéAA\n";
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe(expected);

    // Inspect emitted LLVM IR: inspect() uses direct i64 helpers and no fptosi.sat.
    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const inspectIr = /^define .*@sc_bf_inspect\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(inspectIr).toContain("@sc_str_utf16_len_i64");
    expect(inspectIr).toContain("@sc_str_char_code_at_i64");
    expect(inspectIr).not.toContain("@llvm.fptosi.sat");
    expect(llvm).toContain("@sc_str_from_char_code_i64");

    // Sanitized build (ASan + RC audit) must match identically.
    const sanPath = join(dir, "san");
    const san = await buildFromIr(envelopeOf(mod), {
      outPath: sanPath,
      outDir: dir,
      sanitize: true,
    });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("plain TypeScript String.fromCharCode uses the immortal ASCII table and matches Node across edge cases", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-fromcharcode-ts-"));
  try {
    const src = join(dir, "main.ts");
    writeFileSync(
      src,
      [
        "const vals = [0, 65, 127, 128, 233, 65.9, -0, -1, 65601, Number.NaN, Infinity, -Infinity];",
        "const out: string[] = [];",
        "for (const v of vals) {",
        "  const s = String.fromCharCode(v);",
        "  out.push(String(s.length) + ':' + String(s.charCodeAt(0)));",
        "}",
        "console.log(out.join(','));",
      ].join("\n"),
    );
    const nodeOut = execFileSync(process.execPath, [src], { encoding: "utf8" });

    const outPath = join(dir, "app");
    const res = await compile(src, {
      outPath,
      outDir: dir,
      optimization: "release",
      keepLlvm: true,
    });
    if (!res.ok) throw new Error(JSON.stringify(res.diagnostics, null, 2));
    expect(execFileSync(outPath, { encoding: "utf8" })).toBe(nodeOut);

    const sanPath = join(dir, "app-san");
    const san = await compile(src, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(nodeOut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("i64 container conversions delegate virtual containers (streamed split, scalar slice, suffix cursor) cleanly under ASan", async () => {
  const arrStr: IrType = { kind: "array", elem: STRING };
  const toI64 = (e: IrExpr): IrExpr => ({
    kind: "libCall",
    fn: "int.f64ToI64",
    args: [e],
    type: I64,
    loc,
  });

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
          { id: "csv", name: "csv", type: STRING, mutable: false },
          { id: "parts", name: "parts", type: arrStr, mutable: false },
          { id: "splitLen", name: "splitLen", type: I64, mutable: false },
          { id: "raw", name: "raw", type: STRING, mutable: false },
          { id: "sub", name: "sub", type: STRING, mutable: false },
          { id: "sliceVal", name: "sliceVal", type: I64, mutable: false },
          { id: "cur", name: "cur", type: STRING, mutable: true },
          { id: "cursorSum", name: "cursorSum", type: I64, mutable: true },
        ],
        body: [
          // 1. Streamed split array: parts.length -> 4
          { kind: "varDecl", localId: "csv", init: str("a,bb,ccc,dddd"), loc },
          {
            kind: "varDecl",
            localId: "parts",
            init: {
              kind: "strIntrinsic",
              method: "split",
              receiver: ref("csv", STRING),
              args: [str(","), f64(-1)],
              type: arrStr,
              loc,
            },
            loc,
          },
          {
            kind: "varDecl",
            localId: "splitLen",
            init: toI64({
              kind: "arrIntrinsic",
              method: "length",
              receiver: ref("parts", arrStr),
              args: [],
              type: F64,
              loc,
            }),
            loc,
          },
          // 2. Scalar string slice: "ABCD" -> length 4 + charCodeAt(1) ('B' = 66) = 70
          { kind: "varDecl", localId: "raw", init: str("01ABCDEF89"), loc },
          {
            kind: "varDecl",
            localId: "sub",
            init: {
              kind: "strIntrinsic",
              method: "slice",
              receiver: ref("raw", STRING),
              args: [f64(2), f64(6)],
              type: STRING,
              loc,
            },
            loc,
          },
          {
            kind: "varDecl",
            localId: "sliceVal",
            init: {
              kind: "bin",
              op: "+",
              type: I64,
              loc,
              left: toI64({
                kind: "strIntrinsic",
                method: "length",
                receiver: ref("sub", STRING),
                args: [],
                type: F64,
                loc,
              }),
              right: toI64({
                kind: "strIntrinsic",
                method: "charCodeAt",
                receiver: ref("sub", STRING),
                args: [
                  {
                    kind: "libCall",
                    fn: "int.i64ToF64",
                    args: [i64(1)],
                    type: F64,
                    loc,
                  },
                ],
                type: F64,
                loc,
              }),
            },
            loc,
          },
          // 3. Suffix string cursor: while (cur.length > 0) { sum += cur.charCodeAt(0); cur = cur.slice(1); } -> 65+66+67+68 = 266
          { kind: "varDecl", localId: "cur", init: str("ABCD"), loc },
          { kind: "varDecl", localId: "cursorSum", init: i64(0), loc },
          {
            kind: "while",
            cond: {
              kind: "bin",
              op: ">",
              type: BOOL,
              loc,
              left: toI64({
                kind: "strIntrinsic",
                method: "length",
                receiver: ref("cur", STRING),
                args: [],
                type: F64,
                loc,
              }),
              right: i64(0),
            },
            body: [
              {
                kind: "assign",
                localId: "cursorSum",
                value: {
                  kind: "bin",
                  op: "+",
                  type: I64,
                  loc,
                  left: ref("cursorSum", I64),
                  right: toI64({
                    kind: "strIntrinsic",
                    method: "charCodeAt",
                    receiver: ref("cur", STRING),
                    args: [
                      {
                        kind: "libCall",
                        fn: "int.i64ToF64",
                        args: [i64(0)],
                        type: F64,
                        loc,
                      },
                    ],
                    type: F64,
                    loc,
                  }),
                },
                loc,
              },
              {
                kind: "assign",
                localId: "cur",
                value: {
                  kind: "strIntrinsic",
                  method: "slice",
                  receiver: ref("cur", STRING),
                  args: [f64(1)],
                  type: STRING,
                  loc,
                },
                loc,
              },
            ],
            loc,
          },
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              args: [
                concat(
                  i64ToStr(ref("splitLen", I64)),
                  str(","),
                  i64ToStr(ref("sliceVal", I64)),
                  str(","),
                  i64ToStr(ref("cursorSum", I64)),
                  str("\n"),
                ),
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

  const dir = mkdtempSync(join(tmpdir(), "scriptc-virtual-containers-asan-"));
  try {
    const relPath = join(dir, "rel");
    const rel = await buildFromIr(envelopeOf(mod), {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe("4,70,266\n");

    const sanPath = join(dir, "san");
    const san = await buildFromIr(envelopeOf(mod), {
      outPath: sanPath,
      outDir: dir,
      sanitize: true,
    });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe("4,70,266\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
