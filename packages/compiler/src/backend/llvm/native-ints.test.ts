import { execFile } from "node:child_process";
import { writeFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { execFileSync } from "node:child_process";

const execFileAsync = promisify(execFile);
import {
  BOOL,
  F64,
  I64,
  NULL_T,
  STRING,
  U64,
  VOID,
  type IrExpr,
  type IrModule,
  type IrStmt,
} from "../../ir/ir.js";
import { validateModule } from "../../ir/validate.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "native-ints.ir.json", start: 0, end: 0 };

const i64 = (spelling: string): IrExpr => ({
  kind: "numLit",
  value: Number(spelling),
  spelling,
  type: I64,
  loc,
});
const u64 = (spelling: string): IrExpr => ({
  kind: "numLit",
  value: Number(spelling),
  spelling,
  type: U64,
  loc,
});

function bin(
  op: IrStmt extends never ? never : string,
  left: IrExpr,
  right: IrExpr,
  type = left.type,
): IrExpr {
  return { kind: "bin", op: op as "&", left, right, type, loc };
}

function moduleOf(...body: IrStmt[]): IrModule {
  return {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [{ name: "__main", params: [], returnType: VOID, locals: [], body, loc }],
  };
}

const stmt = (expr: IrExpr): IrStmt => ({ kind: "exprStmt", expr, loc });

test("native integer literals emit their exact decimal spelling", () => {
  const ret = (name: string, value: IrExpr): IrModule => ({
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name,
        params: [],
        returnType: value.type,
        locals: [],
        body: [{ kind: "return", value, loc }],
        loc,
      },
    ],
  });
  const llvm = emitLlvmModule(ret("signed_min", i64("-9223372036854775808"))).concat(
    emitLlvmModule(ret("unsigned_max", u64("18446744073709551615"))),
  );
  expect(llvm).toContain("ret i64 -9223372036854775808");
  expect(llvm).toContain("ret i64 18446744073709551615");
});

test("wrapping arithmetic emits plain add/sub/mul without nsw or nuw", () => {
  const llvm = emitLlvmModule(moduleOf(stmt(bin("+", i64("1"), i64("2")))));
  expect(llvm).toMatch(/ = add i64 .*?, .*?$/m);
  expect(llvm).not.toMatch(/ = add n[su]w i64 /m);
});

test("division guards a zero divisor and the one overflowing quotient", () => {
  const llvm = emitLlvmModule(moduleOf(stmt(bin("/", i64("5"), i64("2")))));
  expect(llvm).toMatch(/ = icmp ne i64 .*?, 0$/m);
  expect(llvm).toContain("call void @scr_trap(ptr");
  expect(llvm).toMatch(/ = icmp eq i64 .*?, -9223372036854775808$/m);
  expect(llvm).toMatch(/ = icmp eq i64 .*?, -1$/m);
  expect(llvm).toMatch(/ = sdiv i64 .*?, .*?$/m);
  expect(llvm).toMatch(/ = phi i64 \[ -9223372036854775808, /m);
});

test("remainder answers zero for INT64_MIN % -1 and srem otherwise", () => {
  const llvm = emitLlvmModule(moduleOf(stmt(bin("%", i64("-7"), i64("2")))));
  expect(llvm).toMatch(/ = srem i64 .*?, .*?$/m);
  expect(llvm).toMatch(/ = phi i64 \[ 0, /m);
});

test("unsigned division is udiv with the same zero guard", () => {
  const llvm = emitLlvmModule(moduleOf(stmt(bin("/", u64("7"), u64("2")))));
  expect(llvm).toMatch(/ = udiv i64 .*?, .*?$/m);
  expect(llvm).not.toMatch(/ = sdiv i64 /m);
});

test("shifts are total: counts at or above the width answer zero or the sign fill", () => {
  const llvm = emitLlvmModule(
    moduleOf(stmt(bin("<<", i64("1"), i64("64"))), stmt(bin(">>", i64("-1"), i64("64")))),
  );
  expect(llvm).toMatch(/ = icmp uge i64 .*?, 64$/m);
  expect(llvm).toMatch(/ = shl i64 .*?, .*?$/m);
  expect(llvm).toMatch(/ = ashr i64 .*?, 63$/m);
  // An unsigned right shift is logical and fills with zero.
  const unsigned = emitLlvmModule(moduleOf(stmt(bin(">>", u64("1"), u64("64")))));
  expect(unsigned).toMatch(/ = lshr i64 .*?, .*?$/m);
  expect(unsigned).not.toMatch(/ = ashr i64 /m);
});

test("comparisons use the kind's signedness", () => {
  const signed = emitLlvmModule(moduleOf(stmt(bin("<", i64("1"), i64("2"), BOOL))));
  expect(signed).toMatch(/ = icmp slt i64 .*?, .*?$/m);
  const unsigned = emitLlvmModule(moduleOf(stmt(bin("<", u64("1"), u64("2"), BOOL))));
  expect(unsigned).toMatch(/ = icmp ult i64 .*?, .*?$/m);
});

test("unary minus wraps and bitwise not is the 64-bit complement", () => {
  const llvm = emitLlvmModule(
    moduleOf(
      stmt({ kind: "unary", op: "-", operand: i64("1"), type: I64, loc }),
      stmt({ kind: "unary", op: "~", operand: u64("1"), type: U64, loc }),
    ),
  );
  expect(llvm).toMatch(/ = sub i64 0, .*?$/m);
  expect(llvm).toMatch(/ = xor i64 .*?, -1$/m);
});

test("a native integer in a union arm wraps and narrows through the raw slot", () => {
  const union = { kind: "union" as const, unionId: "u0" };
  const wrapped: IrExpr = {
    kind: "unionWrap",
    unionId: "u0",
    tag: 0,
    value: i64("7"),
    type: union,
    loc,
  };
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    unions: [{ id: "u0", arms: [I64, NULL_T] }],
    functions: [
      {
        name: "__main",
        params: [],
        returnType: VOID,
        locals: [],
        body: [
          stmt({
            kind: "unionNarrow",
            unionId: "u0",
            tag: 0,
            value: wrapped,
            type: I64,
            loc,
          }),
        ],
        loc,
      },
    ],
  };
  const llvm = emitLlvmModule(mod);
  expect(llvm).toContain("call ptr @scr_union_new_i64(i32 0, i64 7)");
  expect(llvm).toMatch(/ = load i64, ptr .*it\b| = load i64, ptr /m);
});

test("equality of a native-integer union arm compares the 64-bit payload, not the slot", () => {
  // A pointer compare of the payload slot truncates the value on wasm32,
  // where 1 and 4294967297 would answer equal; it also reads as address
  // equality everywhere else. The arm compare must be an i64 compare.
  const union = { kind: "union" as const, unionId: "u0" };
  const wrap = (type: typeof I64 | typeof U64, spelling: string): IrExpr => ({
    kind: "unionWrap",
    unionId: "u0",
    tag: 0,
    value: { kind: "numLit", value: Number(spelling), spelling, type, loc },
    type: union,
    loc,
  });
  const compare = (type: typeof I64 | typeof U64, right: string): IrModule => ({
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    unions: [{ id: "u0", arms: [type, NULL_T] }],
    functions: [
      {
        name: "__main",
        params: [],
        returnType: VOID,
        locals: [],
        body: [
          {
            kind: "exprStmt",
            expr: {
              kind: "unionEq",
              unionId: "u0",
              negated: false,
              sameValue: false,
              left: wrap(type, "1"),
              right: wrap(type, right),
              type: BOOL,
              loc,
            },
            loc,
          },
        ],
        loc,
      },
    ],
  });

  for (const [type, right] of [
    [I64, "4294967297"],
    [U64, "4294967298"],
  ] as const) {
    const llvm = emitLlvmModule(compare(type, right));
    expect(llvm).toMatch(/ = icmp eq i64 /);
    expect(llvm).not.toMatch(/icmp eq ptr [^,]+, [^ ]+ ; i64/);
  }
});

test("logical && over native integers uses the zero test and keeps the kind", () => {
  const ref = (id: string): IrExpr => ({ kind: "varRef", localId: id, type: I64, loc });
  const expr: IrExpr = {
    kind: "logical",
    op: "&&",
    left: ref("x"),
    right: ref("y"),
    type: I64,
    loc,
  };
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: "choose",
        params: [
          { name: "x", localId: "x", type: I64 },
          { name: "y", localId: "y", type: I64 },
        ],
        returnType: I64,
        locals: [
          { id: "x", name: "x", type: I64, mutable: false },
          { id: "y", name: "y", type: I64, mutable: false },
        ],
        body: [{ kind: "return", value: expr, loc }],
        loc,
      },
    ],
  };
  expect(validateModule(mod)).toEqual([]);
  const llvm = emitLlvmModule(mod);
  expect(llvm).toMatch(/ = icmp ne i64 .*?, 0$/m);
  // The logical result is the right operand when the left one is non-zero.
  expect(llvm).toContain("log.r0:");
  expect(llvm).toMatch(/ret i64 /m);
});

test("truthiness is a compare against zero", () => {
  const llvm = emitLlvmModule(
    moduleOf(stmt({ kind: "toBool", operand: i64("1"), type: BOOL, loc })),
  );
  expect(llvm).toMatch(/ = icmp ne i64 .*?, 0$/m);
});

test("validation refuses mixed kinds, refused operators and bad literals", () => {
  const errors = (mod: IrModule): string[] => validateModule(mod).map((error) => error.message);
  expect(errors(moduleOf(stmt(bin("+", i64("1"), u64("2")))))).toContainEqual(
    expect.stringContaining("right operand is u64"),
  );
  expect(errors(moduleOf(stmt(bin(">>>", i64("1"), i64("2")))))).toContainEqual(
    expect.stringContaining("not defined on i64"),
  );
  const missing: IrExpr = { kind: "numLit", value: 1, type: I64, loc };
  expect(errors(moduleOf(stmt(missing)))).toContainEqual(
    expect.stringContaining("requires a decimal spelling"),
  );
  expect(errors(moduleOf(stmt(i64("9223372036854775808"))))).toContainEqual(
    expect.stringContaining("out of range"),
  );
  expect(errors(moduleOf(stmt(i64("-0"))))).toContainEqual(
    expect.stringContaining("-0 is not allowed"),
  );
  expect(errors(moduleOf(stmt(u64("-1"))))).toContainEqual(
    expect.stringContaining("malformed u64 literal"),
  );
  expect(
    errors(moduleOf(stmt({ kind: "unary", op: "!", operand: i64("1"), type: BOOL, loc }))),
  ).toContainEqual(expect.stringContaining("not defined on i64"));
  // The accepted shape validates clean.
  expect(errors(moduleOf(stmt(bin("+", i64("1"), i64("2")))))).toEqual([]);
});

/* The emitted module is assembled and linked against the optional unit and
 * the base runtime, then run: a wrong constant, a malformed instruction or
 * a missing scr_ints symbol fails the build or the exit code. */
test("a native-integer program assembles, links and computes its constants", async () => {
  if (process.platform !== "linux") return;
  let hasZig = true;
  try {
    execFileSync("zig", ["version"], { stdio: "ignore" });
  } catch {
    hasZig = false;
  }
  if (!hasZig) return;
  const exit = (code: number): IrStmt => ({
    kind: "exprStmt",
    expr: {
      kind: "libCall",
      fn: "process.exit",
      args: [{ kind: "numLit", value: code, type: F64, loc }],
      type: VOID,
      loc,
    },
    loc,
  });
  const compare = (name: string, value: IrExpr, want: IrExpr): IrModule["functions"][number] => ({
    name,
    params: [],
    returnType: BOOL,
    locals: [],
    body: [{ kind: "return", value: bin("===", value, want, BOOL), loc }],
    loc,
  });
  const call = (callee: string, args: IrExpr[] = []): IrExpr => ({
    kind: "call",
    callee,
    args,
    type: BOOL,
    loc,
  });
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      {
        name: "__main",
        params: [],
        returnType: VOID,
        locals: [],
        body: [
          {
            kind: "if",
            cond: call("check_wrap"),
            then: [],
            else_: [exit(1)],
            loc,
          },
          {
            kind: "if",
            cond: call("check_div"),
            then: [],
            else_: [exit(2)],
            loc,
          },
          {
            kind: "if",
            cond: call("check_shift"),
            then: [],
            else_: [exit(3)],
            loc,
          },
          {
            kind: "if",
            cond: call("check_ashr"),
            then: [],
            else_: [exit(4)],
            loc,
          },
          {
            kind: "if",
            cond: call("check_rem"),
            then: [],
            else_: [exit(5)],
            loc,
          },
          {
            kind: "if",
            cond: call("check_param", [i64("7")]),
            then: [],
            else_: [exit(6)],
            loc,
          },
          {
            kind: "if",
            cond: call("check_array"),
            then: [],
            else_: [exit(7)],
            loc,
          },
          exit(0),
        ],
        loc,
      },
      compare(
        "check_wrap",
        bin("+", i64("9223372036854775807"), i64("1")),
        i64("-9223372036854775808"),
      ),
      compare(
        "check_div",
        bin("/", i64("-9223372036854775808"), i64("-1")),
        i64("-9223372036854775808"),
      ),
      compare("check_shift", bin(">>", u64("18446744073709551615"), u64("64")), u64("0")),
      compare("check_ashr", bin(">>", i64("-1"), i64("64")), i64("-1")),
      compare("check_rem", bin("%", i64("-9223372036854775808"), i64("-1")), i64("0")),
      {
        name: "check_param",
        params: [{ name: "x", localId: "x", type: I64 }],
        returnType: BOOL,
        locals: [{ id: "x", name: "x", type: I64, mutable: false }],
        body: [
          {
            kind: "return",
            value: bin("===", { kind: "varRef", localId: "x", type: I64, loc }, i64("7"), BOOL),
            loc,
          },
        ],
        loc,
      },
      {
        // A two-element native-integer array literal fills the runtime
        // buffer with raw i64 stores (the multi-value path), and the dense
        // element read answers the exact bits.
        name: "check_array",
        params: [],
        returnType: BOOL,
        locals: [],
        body: [
          {
            kind: "return",
            value: bin(
              "===",
              {
                kind: "arrayGet",
                arr: {
                  kind: "arrayLit",
                  elems: [i64("7"), i64("8")],
                  type: { kind: "array", elem: I64 },
                  loc,
                },
                index: { kind: "numLit", value: 1, type: F64, loc },
                type: I64,
                loc,
              },
              i64("8"),
              BOOL,
            ),
            loc,
          },
        ],
        loc,
      },
      {
        // An i64-returning function whose exception escapes through a
        // finally: the unwind path must return an i64 dummy, never a
        // pointer (LLVM rejects the function otherwise).
        name: "escaping",
        params: [],
        returnType: I64,
        locals: [],
        body: [
          {
            kind: "tryCatch",
            tryBody: [
              { kind: "throw", value: { kind: "strLit", value: "x", type: STRING, loc }, loc },
            ],
            catchBody: null,
            catchLocalId: null,
            finallyBody: [],
            loc,
          },
          { kind: "return", value: i64("1"), loc },
        ],
        loc,
      },
    ],
  };
  const llvm = emitLlvmModule(mod, {
    targetTriple: "x86_64-unknown-linux-gnu",
    pointerBits: 64,
  });
  const dir = await mkdtemp(join(tmpdir(), "scriptc-native-ints-"));
  try {
    const ll = join(dir, "module.ll");
    await writeFile(ll, llvm);
    const bin = join(dir, "program");
    const runtime = fileURLToPath(new URL("../../../../runtime/src/", import.meta.url));
    const { EXECUTABLE_RUNTIME_SOURCES } = await import("../native/runtime-inputs.js");
    await execFileAsync("zig", [
      "cc",
      "-std=c11",
      "-O1",
      "-D_GNU_SOURCE",
      ll,
      join(runtime, "scr_ints.c"),
      ...EXECUTABLE_RUNTIME_SOURCES.map((source) => join(runtime, source)),
      "-lm",
      "-lunwind",
      "-o",
      bin,
    ]);
    const result = await execFileAsync(bin, [], { timeout: 120000 });
    expect(result.stderr).toBe("");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an async function cannot return a native integer", () => {
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: "later",
        params: [],
        returnType: I64,
        locals: [],
        body: [{ kind: "return", value: i64("1"), loc }],
        loc,
        async: true,
      },
    ],
  };
  expect(validateModule(mod).map((error) => error.message)).toContainEqual(
    expect.stringContaining("cannot return i64"),
  );
});

test("an escaping exception returns an i64 dummy on the unwind path", () => {
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      { name: "__main", params: [], returnType: VOID, locals: [], body: [], loc },
      {
        name: "escaping",
        params: [],
        returnType: I64,
        locals: [],
        body: [
          {
            kind: "tryCatch",
            tryBody: [
              { kind: "throw", value: { kind: "strLit", value: "x", type: STRING, loc }, loc },
            ],
            catchBody: null,
            catchLocalId: null,
            finallyBody: [],
            loc,
          },
          { kind: "return", value: i64("1"), loc },
        ],
        loc,
      },
    ],
  };
  const llvm = emitLlvmModule(mod);
  expect(llvm).toContain("ret i64 0");
  expect(llvm).not.toContain("ret ptr null");
});

test("throwing a native integer is refused", () => {
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "__main",
    functions: [
      {
        name: "__main",
        params: [],
        returnType: VOID,
        locals: [],
        body: [{ kind: "throw", value: i64("1"), loc }],
        loc,
      },
    ],
  };
  expect(validateModule(mod).map((error) => error.message)).toContainEqual(
    expect.stringContaining("throw of a i64 value"),
  );
});
