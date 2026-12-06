import { expect, test } from "vitest";
import {
  F64,
  STRING,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrGlobal,
  type IrModule,
  type IrStmt,
} from "../../ir/ir.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "module-context.ts", start: 0, end: 0 };

const counter: IrGlobal = {
  id: "%g.counter",
  name: "counter",
  type: F64,
  mutable: true,
};
const late: IrGlobal = {
  id: "%g.late",
  name: "late",
  type: STRING,
  mutable: false,
  tdz: true,
};
const flag: IrGlobal = {
  id: "%g.flag",
  name: "flag",
  type: { kind: "bool" },
  mutable: true,
};

const num = (value: number): IrExpr => ({ kind: "numLit", value, type: F64, loc });
const read = (id: string, type = F64): IrExpr => ({ kind: "varRef", localId: id, type, loc });
const literal = (value: string): IrExpr => ({ kind: "strLit", value, type: STRING, loc });

/** Reads and writes a few per-instance module bindings, and consumes a
 * regex literal (whose mutable lazy-compile template is module state). */
const work: IrFunction = {
  name: "work",
  params: [],
  returnType: F64,
  locals: [],
  body: [
    { kind: "assign", localId: "%g.counter", value: num(1), loc },
    { kind: "assign", localId: "%g.late", value: literal("set"), initializes: true, loc } as IrStmt,
    {
      kind: "assign",
      localId: "%g.flag",
      value: { kind: "boolLit", value: true, type: { kind: "bool" }, loc },
      loc,
    },
    {
      kind: "exprStmt",
      expr: {
        kind: "call",
        callee: "use",
        args: [{ kind: "regexLit", pattern: "a+b", flags: "g", type: { kind: "regex" }, loc }],
        type: VOID,
        loc,
      },
      loc,
    },
    { kind: "return", value: read("%g.counter"), loc },
  ],
  loc,
};

const use: IrFunction = {
  name: "use",
  params: [{ name: "re", localId: "re", type: { kind: "regex" } }],
  returnType: VOID,
  locals: [{ id: "re", name: "re", type: { kind: "regex" }, mutable: false }],
  body: [],
  loc,
};

const mod: IrModule = {
  irVersion: 17,
  sourceFile: loc.file,
  entry: "main",
  globals: [counter, late, flag],
  functions: [{ name: "main", params: [], returnType: VOID, locals: [], body: [], loc }, work, use],
};

const moduleWith = (overrides: Partial<IrModule>): IrModule => ({ ...mod, ...overrides });

test("module context is off unless the target asks for it", () => {
  const plain = emitLlvmModule(moduleWith({ workers: true }), {});
  expect(plain).not.toContain("%ScrModule");
  expect(plain).toMatch(/@sc_g_counter = internal thread_local(?:\(localexec\))? global double/);
});

test("module context leaves non-worker builds byte-identical", () => {
  const off = emitLlvmModule(mod, {});
  const asked = emitLlvmModule(mod, { moduleContext: true });
  expect(asked).toBe(off);
});

test("class objects live in %ScrModule and start from their shared template", () => {
  const ctor: IrFunction = {
    name: "%C.constructor",
    params: [{ name: "this", localId: "this", type: { kind: "object", className: "C" } }],
    returnType: VOID,
    locals: [
      { id: "this", name: "this", type: { kind: "object", className: "C" }, mutable: false },
    ],
    body: [],
    loc,
  };
  const classModule: IrModule = {
    ...mod,
    globals: [],
    classes: [{ name: "C", fields: [], methods: [], loc }],
    functions: [
      { name: "main", params: [], returnType: VOID, locals: [], body: [], loc },
      ctor,
      {
        name: "value",
        params: [],
        returnType: { kind: "classval", className: "C" },
        locals: [],
        body: [
          {
            kind: "return",
            value: {
              kind: "classRef",
              className: "C",
              type: { kind: "classval", className: "C" },
              loc,
            },
            loc,
          },
        ],
        loc,
      },
    ],
  };
  const llvm = emitLlvmModule({ ...classModule, workers: true }, { moduleContext: true });
  expect(llvm).toContain("%ScrModule = type { i64, %ScrClassObj }");
  // The shared image stays immutable; the isolate's field is the class value.
  expect(llvm).toContain("@sc_co_C = internal constant %ScrClassObj");
  expect(llvm).toContain("load %ScrClassObj, ptr @sc_co_C");
  expect(llvm).toMatch(/getelementptr inbounds %ScrModule, ptr %t\d+, i32 0, i32 1/);
  // Releasing the context clears the properties on the context's object.
  expect(llvm).toMatch(/call void @scr_classobj_clear_properties\(ptr %cclsg\d+\.slot\)/);
});

test("worker builds in module context keep the bindings in one %ScrModule", () => {
  const llvm = emitLlvmModule(moduleWith({ workers: true }), { moduleContext: true });
  // One type with a field per binding and per regex template; the globals
  // themselves are gone.
  expect(llvm).toContain("%ScrModule = type { i64, double, ptr, i1, %ScrRegex }");
  expect(llvm).toContain("@scr_module_main = internal global %ScrModule zeroinitializer");
  expect(llvm).toMatch(/@scr_module_ctx = internal thread_local(?:\(localexec\))? global ptr null/);
  expect(llvm).not.toContain("@sc_g_counter = ");
  expect(llvm).not.toContain("@sc_g_late = ");
  expect(llvm).not.toContain("@sc_g_flag = ");
  // The worker entry allocates the context before module init and frees it
  // from the exit stack.
  expect(llvm).toContain("define internal void @sc_module_context_enter()");
  expect(llvm).toContain("call ptr @calloc(i64 1, i64 %size)");
  expect(llvm).toContain("define internal void @sc_module_context_exit()");
  expect(llvm).toContain("call i32 @scr_context_atexit(ptr @sc_module_context_exit)");
  expect(llvm).toContain("call void @sc_module_context_enter()");
  // A function that touches the bindings loads the context once and
  // addresses the fields through it.
  expect(llvm).toMatch(
    /%t\d+ = call ptr @llvm\.threadlocal\.address\.p0\(ptr @scr_module_ctx\)[\s\S]*?%t\d+ = select i1 %t\d+, ptr @scr_module_main, ptr %t\d+/,
  );
  expect(llvm).toMatch(/getelementptr inbounds %ScrModule, ptr %t\d+, i32 0, i32 1/);
  expect(llvm).toMatch(/getelementptr inbounds %ScrModule, ptr %t\d+, i32 0, i32 4/);
});
