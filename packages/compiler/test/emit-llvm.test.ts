import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";
import { compileC } from "../src/backend/native-toolchain.js";
import { NATIVE_TARGETS, nativeCodegenTarget } from "../src/backend/targets.js";
import { validateModule } from "../src/ir/validate.js";
import { fibModule } from "./fixtures/fib-ir.js";
import { BOOL, F64, STRING, VOID, type IrExpr, type IrModule } from "../src/ir/ir.js";

const execFileAsync = promisify(execFile);

async function emitCompileRun(mod: IrModule, sanitize = true): Promise<string> {
  expect(validateModule(mod)).toEqual([]);
  const dir = await mkdtemp(join(tmpdir(), "scriptc-emit-"));
  const cPath = join(dir, "program.ll");
  await writeFile(cPath, emitLlvmModule(mod));
  const outPath = join(dir, "program");
  await compileC({ cPath, outPath, sanitize });
  const { stdout } = await execFileAsync(outPath);
  return stdout;
}

test("hand-built fib IR compiles and prints 55", async () => {
  expect(await emitCompileRun(fibModule)).toBe("55\n");
});

test("strings: literals, concat in a loop, toString, RC-clean under audit", async () => {
  const loc = { file: "s.ts", start: 0, end: 0 };
  const str = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
  // let acc = "x"; let i = 0;
  // while (i < 3) { acc = acc + ("-" + i); i = i + 1; }
  // console.log(acc, acc === "x-0-1-2", "α∂" < "β");
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: "s.ts",
    entry: "__main",
    functions: [
      {
        name: "__main",
        params: [],
        returnType: VOID,
        locals: [
          { id: "acc.0", name: "acc", type: STRING, mutable: true },
          { id: "i.0", name: "i", type: F64, mutable: true },
        ],
        body: [
          { kind: "varDecl", localId: "acc.0", init: str("x"), loc },
          { kind: "varDecl", localId: "i.0", init: num(0), loc },
          {
            kind: "while",
            cond: {
              kind: "bin",
              op: "<",
              left: { kind: "varRef", localId: "i.0", type: F64, loc },
              right: num(3),
              type: BOOL,
              loc,
            },
            body: [
              {
                kind: "assign",
                localId: "acc.0",
                value: {
                  kind: "strConcat",
                  left: { kind: "varRef", localId: "acc.0", type: STRING, loc },
                  right: {
                    kind: "strConcat",
                    left: str("-"),
                    right: {
                      kind: "toString",
                      operand: { kind: "varRef", localId: "i.0", type: F64, loc },
                      type: STRING,
                      loc,
                    },
                    type: STRING,
                    loc,
                  },
                  type: STRING,
                  loc,
                },
                loc,
              },
              {
                kind: "assign",
                localId: "i.0",
                value: {
                  kind: "bin",
                  op: "+",
                  left: { kind: "varRef", localId: "i.0", type: F64, loc },
                  right: num(1),
                  type: F64,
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
              kind: "intrinsic",
              name: "console.log",
              args: [
                { kind: "varRef", localId: "acc.0", type: STRING, loc },
                {
                  kind: "strEq",
                  negated: false,
                  left: { kind: "varRef", localId: "acc.0", type: STRING, loc },
                  right: str("x-0-1-2"),
                  type: BOOL,
                  loc,
                },
                { kind: "strCmp", op: "<", left: str("α∂"), right: str("β"), type: BOOL, loc },
              ],
              type: VOID,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
    ],
  };
  expect(await emitCompileRun(mod)).toBe("x-0-1-2 true true\n");
});

test("short-circuit: right operand of && only evaluates when left is true", async () => {
  const loc = { file: "l.ts", start: 0, end: 0 };
  const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
  // function sideEffect(): boolean { console.log("evaluated"); return true; }
  // if (false && sideEffect()) {} ; if (true || sideEffect()) {}
  // console.log("done")
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: "l.ts",
    entry: "__main",
    functions: [
      {
        name: "sideEffect",
        params: [],
        returnType: BOOL,
        locals: [],
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "intrinsic",
              name: "console.log",
              args: [{ kind: "strLit", value: "evaluated", type: STRING, loc }],
              type: VOID,
              loc,
            },
            loc,
          },
          { kind: "return", value: { kind: "boolLit", value: true, type: BOOL, loc }, loc },
        ],
        loc,
      },
      {
        name: "__main",
        params: [],
        returnType: VOID,
        locals: [],
        body: [
          {
            kind: "if",
            cond: {
              kind: "logical",
              op: "&&",
              left: { kind: "boolLit", value: false, type: BOOL, loc },
              right: { kind: "call", callee: "sideEffect", args: [], type: BOOL, loc },
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "exprStmt",
                expr: { kind: "intrinsic", name: "console.log", args: [num(1)], type: VOID, loc },
                loc,
              },
            ],
            else_: null,
            loc,
          },
          {
            kind: "if",
            cond: {
              kind: "logical",
              op: "||",
              left: { kind: "boolLit", value: true, type: BOOL, loc },
              right: { kind: "call", callee: "sideEffect", args: [], type: BOOL, loc },
              type: BOOL,
              loc,
            },
            then: [
              {
                kind: "exprStmt",
                expr: {
                  kind: "intrinsic",
                  name: "console.log",
                  args: [{ kind: "strLit", value: "done", type: STRING, loc }],
                  type: VOID,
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
    ],
  };
  expect(await emitCompileRun(mod)).toBe("done\n");
});

test("string params: callee owns and releases; returns transfer ownership", async () => {
  const loc = { file: "p.ts", start: 0, end: 0 };
  // function greet(who: string): string { return "hi " + who; }
  // console.log(greet("world"));
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: "p.ts",
    entry: "__main",
    functions: [
      {
        name: "greet",
        params: [{ localId: "who.0", name: "who", type: STRING }],
        returnType: STRING,
        locals: [{ id: "who.0", name: "who", type: STRING, mutable: false }],
        body: [
          {
            kind: "return",
            value: {
              kind: "strConcat",
              left: { kind: "strLit", value: "hi ", type: STRING, loc },
              right: { kind: "varRef", localId: "who.0", type: STRING, loc },
              type: STRING,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
      {
        name: "__main",
        params: [],
        returnType: VOID,
        locals: [],
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "intrinsic",
              name: "console.log",
              args: [
                {
                  kind: "call",
                  callee: "greet",
                  args: [{ kind: "strLit", value: "world", type: STRING, loc }],
                  type: STRING,
                  loc,
                },
              ],
              type: VOID,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
    ],
  };
  expect(await emitCompileRun(mod)).toBe("hi world\n");
});

test("the emitted .ll names the target's data layout, and opt and clang keep the log argument at offset 8", async () => {
  const target = nativeCodegenTarget();
  if (target === null) return;
  const mod = fibModule;
  const text = emitLlvmModule(mod, {
    targetTriple: target.llvmTriple,
    dataLayout: target.dataLayout,
  });
  expect(text).toContain(`target datalayout = "${target.dataLayout}"`);
  expect(text).toContain(`target triple = "${target.llvmTriple}"`);
  const dir = await mkdtemp(join(tmpdir(), "scriptc-emit-layout-"));
  const llPath = join(dir, "program.ll");
  const outPath = join(dir, "program");
  await writeFile(llPath, text);
  // Without a data layout, clang assumes i64 alignment 4 and stores a log
  // argument's 8-byte union at offset 4, which prints the wrong value.
  await compileC({ cPath: llPath, outPath });
  expect((await execFileAsync(outPath)).stdout).toBe("55\n");
  // The same text after the optimizer, as opt and llc read it.
  let opt: string;
  try {
    opt = (await execFileAsync("opt", ["--version"])).stdout;
  } catch {
    return;
  }
  expect(opt.length).toBeGreaterThan(0);
  const optimized = join(dir, "optimized.ll");
  await execFileAsync("opt", ["-passes=default<O2>", "-S", llPath, "-o", optimized]);
  await writeFile(join(dir, "program2.ll"), await readFile(optimized, "utf8"));
  const outPath2 = join(dir, "program2");
  await compileC({ cPath: optimized, outPath: outPath2 });
  expect((await execFileAsync(outPath2)).stdout).toBe("55\n");
});

test("every target's module header names its data layout and triple", () => {
  for (const target of NATIVE_TARGETS) {
    const text = emitLlvmModule(fibModule, {
      targetTriple: target.llvmTriple,
      dataLayout: target.dataLayout,
    });
    expect(text).toContain(`target datalayout = "${target.dataLayout}"`);
    expect(text).toContain(`target triple = "${target.llvmTriple}"`);
  }
});
