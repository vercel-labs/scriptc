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

test("base-10 i64/u64 string concatenation formats exact-in-f64 values directly and preserves full 64-bit precision on fallback under ASan", async () => {
  const loc = { file: "native-int-concat.ir.json", start: 0, end: 1 };
  const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
  const i64 = (n: number, spelling = String(n)): IrExpr => ({
    kind: "numLit",
    value: n,
    spelling,
    type: I64,
    loc,
  });
  const u64 = (n: number, spelling = String(n)): IrExpr => ({
    kind: "numLit",
    value: n,
    spelling,
    type: U64,
    loc,
  });
  const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
  const iStr = (x: IrExpr, radix = i64(10)): IrExpr => ({
    kind: "libCall",
    fn: "int.i64ToString",
    args: [x, radix],
    type: STRING,
    loc,
  });
  const uStr = (x: IrExpr, radix = i64(10)): IrExpr => ({
    kind: "libCall",
    fn: "int.u64ToString",
    args: [x, radix],
    type: STRING,
    loc,
  });
  const cat = (left: IrExpr, right: IrExpr): IrExpr => ({
    kind: "strConcat",
    left,
    right,
    type: STRING,
    loc,
  });

  const mod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "twoPartSigned",
        params: [{ localId: "x", name: "x", type: I64 }],
        returnType: STRING,
        locals: [{ id: "x", name: "x", type: I64, mutable: false }],
        body: [{ kind: "return", value: cat(str("b"), iStr(ref("x", I64))), loc }],
        loc,
      },
      {
        name: "twoPartUnsigned",
        params: [{ localId: "x", name: "x", type: U64 }],
        returnType: STRING,
        locals: [{ id: "x", name: "x", type: U64, mutable: false }],
        body: [{ kind: "return", value: cat(str("u"), uStr(ref("x", U64))), loc }],
        loc,
      },
      {
        name: "multiPartMixed",
        params: [
          { localId: "a", name: "a", type: I64 },
          { localId: "b", name: "b", type: U64 },
        ],
        returnType: STRING,
        locals: [
          { id: "a", name: "a", type: I64, mutable: false },
          { id: "b", name: "b", type: U64, mutable: false },
        ],
        body: [
          {
            kind: "return",
            value: cat(
              cat(cat(cat(str("["), iStr(ref("a", I64))), str(":")), uStr(ref("b", U64))),
              str("]"),
            ),
            loc,
          },
        ],
        loc,
      },
      {
        name: "hexRadix",
        params: [{ localId: "x", name: "x", type: I64 }],
        returnType: STRING,
        locals: [{ id: "x", name: "x", type: I64, mutable: false }],
        body: [{ kind: "return", value: cat(str("0x"), iStr(ref("x", I64), i64(16))), loc }],
        loc,
      },
      {
        name: "selfAppendLoop",
        params: [{ localId: "x", name: "x", type: I64 }],
        returnType: STRING,
        locals: [
          { id: "x", name: "x", type: I64, mutable: false },
          { id: "s", name: "s", type: STRING, mutable: true },
        ],
        body: [
          { kind: "varDecl", localId: "s", init: str("S="), loc },
          {
            kind: "assign",
            localId: "s",
            value: cat(cat(ref("s", STRING), iStr(ref("x", I64))), str(";")),
            loc,
          },
          { kind: "return", value: ref("s", STRING), loc },
        ],
        loc,
      },
      {
        name: "main",
        params: [],
        returnType: VOID,
        locals: [
          { id: "out", name: "out", type: STRING, mutable: true },
          { id: "bigPos", name: "bigPos", type: I64, mutable: false },
          { id: "bigNeg", name: "bigNeg", type: I64, mutable: false },
          { id: "maxI64", name: "maxI64", type: I64, mutable: false },
          { id: "minI64", name: "minI64", type: I64, mutable: false },
          { id: "maxU64", name: "maxU64", type: U64, mutable: false },
        ],
        body: [
          {
            kind: "varDecl",
            localId: "bigPos",
            init: i64(9007199254740992, "9007199254740993"),
            loc,
          },
          {
            kind: "varDecl",
            localId: "bigNeg",
            init: {
              kind: "bin",
              op: "-",
              left: i64(0),
              right: ref("bigPos", I64),
              type: I64,
              loc,
            },
            loc,
          },
          {
            kind: "varDecl",
            localId: "maxI64",
            init: i64(9223372036854776000, "9223372036854775807"),
            loc,
          },
          {
            kind: "varDecl",
            localId: "minI64",
            init: {
              kind: "bin",
              op: "+",
              left: ref("maxI64", I64),
              right: i64(1),
              type: I64,
              loc,
            },
            loc,
          },
          {
            kind: "varDecl",
            localId: "maxU64",
            init: u64(18446744073709552000, "18446744073709551615"),
            loc,
          },
          { kind: "varDecl", localId: "out", init: str(""), loc },
          ...[
            { kind: "call" as const, callee: "twoPartSigned", args: [i64(0)], type: STRING, loc },
            { kind: "call" as const, callee: "twoPartSigned", args: [i64(-42)], type: STRING, loc },
            {
              kind: "call" as const,
              callee: "twoPartSigned",
              args: [i64(9007199254740992, "9007199254740992")],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "twoPartSigned",
              args: [ref("bigPos", I64)],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "twoPartSigned",
              args: [ref("bigNeg", I64)],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "twoPartSigned",
              args: [ref("maxI64", I64)],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "twoPartSigned",
              args: [ref("minI64", I64)],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "twoPartUnsigned",
              args: [u64(42)],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "twoPartUnsigned",
              args: [ref("maxU64", U64)],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "multiPartMixed",
              args: [i64(-7), u64(99)],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "multiPartMixed",
              args: [ref("minI64", I64), ref("maxU64", U64)],
              type: STRING,
              loc,
            },
            { kind: "call" as const, callee: "hexRadix", args: [i64(255)], type: STRING, loc },
            {
              kind: "call" as const,
              callee: "selfAppendLoop",
              args: [i64(123)],
              type: STRING,
              loc,
            },
            {
              kind: "call" as const,
              callee: "selfAppendLoop",
              args: [ref("bigPos", I64)],
              type: STRING,
              loc,
            },
          ].map((callExpr) => ({
            kind: "assign" as const,
            localId: "out",
            value: cat(cat(ref("out", STRING), callExpr), str("|")),
            loc,
          })),
          {
            kind: "exprStmt",
            expr: {
              kind: "libCall",
              fn: "process.stdoutWrite",
              args: [ref("out", STRING)],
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
    capabilities: ["core-static", "ints"],
    sources: [{ file: loc.file }],
    module: mod,
  };
  const head = JSON.stringify({ ...env, module: null });
  const text = `${head.slice(0, head.lastIndexOf('"module":null'))}"module":${serializeModule(mod, true)}}`;

  const expected =
    [
      "b0",
      "b-42",
      "b9007199254740992",
      "b9007199254740993",
      "b-9007199254740993",
      "b9223372036854775807",
      "b-9223372036854775808",
      "u42",
      "u18446744073709551615",
      "[-7:99]",
      "[-9223372036854775808:18446744073709551615]",
      "0xff",
      "S=123;",
      "S=9007199254740993;",
    ].join("|") + "|";

  const dir = mkdtempSync(join(tmpdir(), "scriptc-int-concat-"));
  try {
    const relPath = join(dir, "rel");
    const rel = await buildFromIr(text, {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe(expected);

    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const twoIr = /^define .*@sc_b?f_twoPartSigned\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(twoIr).toContain("@scr_str_concat_f64");
    expect(twoIr).toContain("cold");

    const multiIr = /^define .*@sc_b?f_multiPartMixed\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(multiIr).toContain("@scr_str_concat_mixed");
    expect(multiIr).toContain("cold");

    const hexIr = /^define .*@sc_b?f_hexRadix\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(hexIr).toContain("@scr_i64_to_str");
    expect(hexIr).not.toContain("@scr_str_concat_f64");

    const sanPath = join(dir, "san");
    const san = await buildFromIr(text, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
