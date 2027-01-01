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
  type IrType,
} from "../src/ir/ir.js";
import { IR_VERSION, serializeModule } from "../src/ir/serialize.js";

test("plain TypeScript split loops with cached immutable length stream without building an array and match Node under ASan", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-split-cached-len-ts-"));
  try {
    const src = join(dir, "main.ts");
    writeFileSync(
      src,
      [
        "function joinNonEmpty(p: string): string {",
        "  const parts = p.split('/');",
        "  const n = parts.length;",
        "  const out: string[] = [];",
        "  for (let i = 0; i < n; i++) {",
        "    const seg = parts[i]!;",
        "    if (seg !== '' && seg !== '.') out.push(seg);",
        "  }",
        "  return out.join('/');",
        "}",
        "function sumAndCount(csv: string): string {",
        "  const parts = csv.split(',');",
        "  const n = parts.length;",
        "  let chars = 0;",
        "  for (let i = 0; i < n; i++) {",
        "    const seg = parts[i]!;",
        "    chars += seg.length;",
        "  }",
        "  return chars + ':' + n;",
        "}",
        "function mutatedBound(csv: string): string {",
        "  const parts = csv.split(',');",
        "  let n = parts.length;",
        "  n = 2;",
        "  const out: string[] = [];",
        "  for (let i = 0; i < n; i++) {",
        "    const seg = parts[i]!;",
        "    out.push(seg);",
        "  }",
        "  return out.join('|');",
        "}",
        "function withLimits(csv: string): string {",
        "  const p2 = csv.split(',', 2);",
        "  const n2 = p2.length;",
        "  const a: string[] = [];",
        "  for (let i = 0; i < n2; i++) {",
        "    const seg = p2[i]!;",
        "    a.push(seg);",
        "  }",
        "  const p0 = csv.split(',', 0);",
        "  const n0 = p0.length;",
        "  let c0 = 0;",
        "  for (let i = 0; i < n0; i++) {",
        "    const seg = p0[i]!;",
        "    c0 += seg.length;",
        "  }",
        "  return a.join('+') + ':' + c0;",
        "}",
        "console.log([",
        "  joinNonEmpty('/a/./b//c/'),",
        "  sumAndCount('alpha,beta,gamma'),",
        "  mutatedBound('w,x,y,z'),",
        "  withLimits('p,q,r,s'),",
        "].join(' ; '));",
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

    // joinNonEmpty uses a loop-bound-only cached length: neither eager split nor split_count runs.
    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const joinIr = /^define .*@sc_bf_joinNonEmpty\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(joinIr).toContain("@scr_str_split_cursor_next");
    expect(joinIr).not.toContain("@scr_str_split_limit");
    expect(joinIr).not.toContain("@scr_str_split_count");

    const sanPath = join(dir, "app-san");
    const san = await compile(src, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe(nodeOut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("external IR split loops with i64 counter and cached i64 length stream without eager split or count under ASan", async () => {
  const loc = { file: "split-i64-stream.ir.json", start: 0, end: 1 };
  const arrStr: IrType = { kind: "array", elem: STRING };
  const ref = (localId: string, type: IrType): IrExpr => ({ kind: "varRef", localId, type, loc });
  const i64 = (n: number): IrExpr => ({
    kind: "numLit",
    value: n,
    spelling: String(n),
    type: I64,
    loc,
  });
  const f64 = (n: number): IrExpr => ({ kind: "numLit", value: n, type: F64, loc });
  const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });

  const mod: IrModule = {
    irVersion: IR_VERSION,
    sourceFile: loc.file,
    entry: "main",
    functions: [
      {
        name: "countSegChars",
        params: [{ localId: "p", name: "p", type: STRING }],
        returnType: I64,
        locals: [
          { id: "p", name: "p", type: STRING, mutable: false },
          { id: "parts", name: "parts", type: arrStr, mutable: false },
          { id: "n", name: "n", type: I64, mutable: false },
          { id: "i", name: "i", type: I64, mutable: true },
          { id: "seg", name: "seg", type: STRING, mutable: false },
          { id: "total", name: "total", type: I64, mutable: true },
        ],
        body: [
          { kind: "varDecl", localId: "total", init: i64(0), loc },
          {
            kind: "varDecl",
            localId: "parts",
            init: {
              kind: "strIntrinsic",
              method: "split",
              receiver: ref("p", STRING),
              args: [str("/"), f64(4294967295)],
              type: arrStr,
              loc,
            },
            loc,
          },
          {
            kind: "varDecl",
            localId: "n",
            init: {
              kind: "libCall",
              fn: "int.f64ToI64",
              args: [
                {
                  kind: "arrIntrinsic",
                  method: "length",
                  receiver: ref("parts", arrStr),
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
              {
                kind: "varDecl",
                localId: "seg",
                init: {
                  kind: "arrayGet",
                  arr: ref("parts", arrStr),
                  index: {
                    kind: "libCall",
                    fn: "int.i64ToF64",
                    args: [ref("i", I64)],
                    type: F64,
                    loc,
                  },
                  type: STRING,
                  loc,
                },
                loc,
              },
              {
                kind: "assign",
                localId: "total",
                value: {
                  kind: "bin",
                  op: "+",
                  left: ref("total", I64),
                  right: {
                    kind: "bin",
                    op: "+",
                    left: {
                      kind: "libCall",
                      fn: "int.f64ToI64",
                      args: [
                        {
                          kind: "strIntrinsic",
                          method: "length",
                          receiver: ref("seg", STRING),
                          args: [],
                          type: F64,
                          loc,
                        },
                      ],
                      type: I64,
                      loc,
                    },
                    right: ref("i", I64),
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
          { kind: "return", value: ref("total", I64), loc },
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
              type: BOOL,
              loc,
              args: [
                {
                  kind: "libCall",
                  fn: "int.i64ToString",
                  args: [
                    {
                      kind: "call",
                      callee: "countSegChars",
                      args: [str("alpha/beta//gamma")],
                      type: I64,
                      loc,
                    },
                    i64(10),
                  ],
                  type: STRING,
                  loc,
                },
              ],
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

  // "alpha"(5)+0 + "beta"(4)+1 + ""(0)+2 + "gamma"(5)+3 = 5 + 5 + 2 + 8 = 20
  const dir = mkdtempSync(join(tmpdir(), "scriptc-split-i64-"));
  try {
    const relPath = join(dir, "rel");
    const rel = await buildFromIr(text, {
      outPath: relPath,
      outDir: dir,
      optimization: "speed",
      keepLlvm: true,
    });
    if (!rel.ok) throw new Error(JSON.stringify(rel.diagnostics, null, 2));
    expect(execFileSync(relPath, { encoding: "utf8" })).toBe("20");

    const llvm = readFileSync(rel.llvmPath!, "utf8");
    const fnIr = /^define .*@sc_bf_countSegChars\([^]*?^}/m.exec(llvm)?.[0] ?? "";
    expect(fnIr).toContain("@scr_str_split_cursor_next");
    expect(fnIr).not.toContain("@scr_str_split_limit");
    expect(fnIr).not.toContain("@scr_str_split_count");

    const sanPath = join(dir, "san");
    const san = await buildFromIr(text, { outPath: sanPath, outDir: dir, sanitize: true });
    if (!san.ok) throw new Error(JSON.stringify(san.diagnostics, null, 2));
    expect(execFileSync(sanPath, { encoding: "utf8" })).toBe("20");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
