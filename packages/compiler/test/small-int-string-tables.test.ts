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
import { BOOL, I64, STRING, U64, VOID, type IrExpr, type IrModule } from "../src/ir/ir.js";
import { serializeModule } from "../src/ir/serialize.js";

test("small masked and modulo integer string formatting uses immortal constant tables with Node parity under ASan", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-small-int-tables-"));
  try {
    const src = join(dir, "main.ts");
    writeFileSync(
      src,
      [
        "function hotMask(n: number): number {",
        "  let acc = 0;",
        "  for (let i = 0; i < n; i++) {",
        "    const s = 'b' + String(i & 63);",
        "    acc += s.length + s.charCodeAt(1);",
        "  }",
        "  return acc;",
        "}",
        "function manyPrefixes(x: number): string {",
        "  const parts = [",
        "    'p0_' + String(x & 3), 'p1_' + String(x & 3), 'p2_' + String(x & 3), 'p3_' + String(x & 3),",
        "    'p4_' + String(x & 3), 'p5_' + String(x & 3), 'p6_' + String(x & 3), 'p7_' + String(x & 3),",
        "    'p8_' + String(x & 3), 'p9_' + String(x & 3), 'p10_' + String(x & 3), 'p11_' + String(x & 3),",
        "    'p12_' + String(x & 3), 'p13_' + String(x & 3), 'p14_' + String(x & 3), 'p15_' + String(x & 3),",
        "    'p16_' + String(x & 3), 'p17_' + String(x & 3), 'p18_' + String(x & 3), 'p19_' + String(x & 3),",
        "  ];",
        "  return parts.join(',');",
        "}",
        "let calls = 0;",
        "function bump(v: number): number {",
        "  calls += 1;",
        "  return v;",
        "}",
        "function probeEdge(x: number): string {",
        "  return [",
        "    'b' + String(x & 63),",
        "    'b' + String(63 & x),",
        "    'm' + String(x % 16),",
        "    String(x & 15),",
        "    String(x % 10),",
        "  ].join(',');",
        "}",
        "const side = 'p' + String(bump(19) & 15);",
        "console.log([",
        "  hotMask(100),",
        "  side + ':' + calls,",
        "  probeEdge(0),",
        "  probeEdge(-0),",
        "  probeEdge(63),",
        "  probeEdge(-1),",
        "  probeEdge(-5),",
        "  probeEdge(1.5),",
        "  probeEdge(NaN),",
        "  probeEdge(Infinity),",
        "  probeEdge(-Infinity),",
        "  manyPrefixes(2),",
        "].join(' | '));",
      ].join("\n"),
    );

    const nodeOut = execFileSync(process.execPath, [src], { encoding: "utf8" });

    const outPath = join(dir, "app");
    const rel = await compile(src, {
      outPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(outPath, { encoding: "utf8" })).toBe(nodeOut);

    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const hotIr = /^define .*@sc_b?f_(?:hotMask|manyPrefixes)(?:\.i32)?\([^]*?^}/gm;
    const bodies = [...llvm.matchAll(hotIr)].map((m) => m[0]).join("\n");
    expect(bodies).not.toContain("@scr_str_concat_f64(");
    expect(bodies).not.toContain("@scr_f64_to_scrstr(");

    const sanPath = join(dir, "app-san");
    const san = await compile(src, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(nodeOut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("native i64 and u64 small masked/modulo decimal concat uses constant tables and preserves negative and hex fallbacks under ASan", async () => {
  const loc = { file: "small-int-tables-native.ir.json", start: 0, end: 1 };
  const i64 = (v: number, spelling = String(v)): IrExpr => ({
    kind: "numLit",
    value: v,
    spelling,
    type: I64,
    loc,
  });
  const u64 = (v: number, spelling = String(v)): IrExpr => ({
    kind: "numLit",
    value: v,
    spelling,
    type: U64,
    loc,
  });
  const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
  const ref = (localId: string, type: typeof I64 | typeof U64 | typeof STRING): IrExpr => ({
    kind: "varRef",
    localId,
    type,
    loc,
  });
  const i64Str = (arg: IrExpr, radix = 10): IrExpr => ({
    kind: "libCall",
    fn: "int.i64ToString",
    args: [arg, i64(radix)],
    type: STRING,
    loc,
  });
  const u64Str = (arg: IrExpr, radix = 10): IrExpr => ({
    kind: "libCall",
    fn: "int.u64ToString",
    args: [arg, i64(radix)],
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
    irVersion: 17,
    sourceFile: loc.file,
    entry: "%entry",
    functions: [
      {
        name: "fmtMask",
        params: [{ name: "k", localId: "k", type: I64 }],
        returnType: STRING,
        locals: [{ id: "k", name: "k", type: I64, mutable: false }],
        body: [
          {
            kind: "return",
            value: cat(
              str("b"),
              i64Str({ kind: "bin", op: "&", left: ref("k", I64), right: i64(63), type: I64, loc }),
            ),
            loc,
          },
        ],
        loc,
      },
      {
        name: "fmtModI64",
        params: [{ name: "k", localId: "k", type: I64 }],
        returnType: STRING,
        locals: [{ id: "k", name: "k", type: I64, mutable: false }],
        body: [
          {
            kind: "return",
            value: cat(
              str("m"),
              i64Str({ kind: "bin", op: "%", left: ref("k", I64), right: i64(16), type: I64, loc }),
            ),
            loc,
          },
        ],
        loc,
      },
      {
        name: "fmtModU64",
        params: [{ name: "u", localId: "u", type: U64 }],
        returnType: STRING,
        locals: [{ id: "u", name: "u", type: U64, mutable: false }],
        body: [
          {
            kind: "return",
            value: cat(
              str("u"),
              u64Str({ kind: "bin", op: "%", left: ref("u", U64), right: u64(16), type: U64, loc }),
            ),
            loc,
          },
        ],
        loc,
      },
      {
        name: "fmtHex",
        params: [{ name: "k", localId: "k", type: I64 }],
        returnType: STRING,
        locals: [{ id: "k", name: "k", type: I64, mutable: false }],
        body: [
          {
            kind: "return",
            value: cat(
              str("x"),
              i64Str(
                { kind: "bin", op: "&", left: ref("k", I64), right: i64(63), type: I64, loc },
                16,
              ),
            ),
            loc,
          },
        ],
        loc,
      },
      {
        name: "%entry",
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
                cat(
                  cat(
                    cat(
                      cat(
                        {
                          kind: "call",
                          callee: "fmtMask",
                          args: [i64(-1, "-1")],
                          type: STRING,
                          loc,
                        },
                        str("|"),
                      ),
                      {
                        kind: "call",
                        callee: "fmtMask",
                        args: [i64(Number("-9223372036854775808"), "-9223372036854775808")],
                        type: STRING,
                        loc,
                      },
                    ),
                    cat(
                      str("|"),
                      cat(
                        {
                          kind: "call",
                          callee: "fmtModI64",
                          args: [i64(23)],
                          type: STRING,
                          loc,
                        },
                        cat(str("|"), {
                          kind: "call",
                          callee: "fmtModI64",
                          args: [i64(-23, "-23")],
                          type: STRING,
                          loc,
                        }),
                      ),
                    ),
                  ),
                  cat(
                    str("|"),
                    cat(
                      {
                        kind: "call",
                        callee: "fmtModU64",
                        args: [u64(Number("18446744073709551615"), "18446744073709551615")],
                        type: STRING,
                        loc,
                      },
                      cat(str("|"), {
                        kind: "call",
                        callee: "fmtHex",
                        args: [i64(31)],
                        type: STRING,
                        loc,
                      }),
                    ),
                  ),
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

  const dir = mkdtempSync(join(tmpdir(), "scriptc-small-int-tables-ir-"));
  try {
    const relPath = join(dir, "rel");
    const rel = await buildFromIr(text, {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe("b63|b0|m7|m-7|u15|x1f");

    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const maskIr = /^define .*@sc_b?f_fmtMask\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(maskIr).not.toContain("@scr_str_concat_f64");
    expect(maskIr).not.toContain("@scr_i64_to_str");

    const sanPath = join(dir, "san");
    const san = await buildFromIr(text, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe("b63|b0|m7|m-7|u15|x1f");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
