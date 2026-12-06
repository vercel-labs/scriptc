import { expect, test } from "vitest";
import {
  F64,
  VOID,
  funcOf,
  type IrFunction,
  type IrModule,
  type IrStmt,
} from "../../ir/ir.js";
import { assignLegacyTiers } from "../../ir/tiers.js";
import { emitLlvmModule } from "./emitter.js";

const loc = { file: "ffi-boundary.ts", start: 0, end: 0 };

/** A module whose `main` passes a closure to a native import that invokes
 * it: the import's callback adapter is the compiled-callback boundary, and
 * the native call is bracketed with the call-depth enter/leave. */
function callbackModule(): IrModule {
  const callbackType = funcOf([F64], F64);
  const callback: IrFunction = {
    name: "cb1",
    params: [{ localId: "value", name: "value", type: F64 }],
    locals: [{ id: "value", name: "value", type: F64, mutable: false }],
    returnType: F64,
    body: [{ kind: "return", value: { kind: "varRef", localId: "value", type: F64, loc }, loc }],
    loc,
  };
  const call: IrStmt = {
    kind: "exprStmt",
    expr: {
      kind: "ffiCall",
      import: "apply",
      args: [
        {
          kind: "closure",
          fnName: "cb1",
          captures: [],
          type: callbackType,
          loc,
        },
        { kind: "numLit", value: 1, type: F64, loc },
      ],
      type: F64,
      loc,
    },
    loc,
  };
  const mod: IrModule = {
    irVersion: 17,
    sourceFile: loc.file,
    entry: "main",
    unions: [],
    ffiImports: [
      {
        name: "apply",
        symbol: "sf_apply",
        library: "native",
        params: [
          {
            callback: {
              id: "cb",
              params: ["f64"],
              returns: "f64",
              lifetime: "call",
              invoke: "script-thread",
            },
          },
          "f64",
        ],
        returns: "f64",
      },
    ],
    functions: [
      {
        name: "main",
        params: [],
        locals: [],
        returnType: VOID,
        body: [call],
        loc,
      },
      callback,
    ],
  };
  assignLegacyTiers(mod.functions);
  return mod;
}

test("a compiled callback settles a pending exception at its native boundary", () => {
  const llvm = emitLlvmModule(callbackModule());
  // The adapter asks the runtime whether the callback left an exception
  // pending at a host boundary, and hands native code a native dummy
  // instead of reading the callback's script-ABI result.
  expect(llvm).toContain("call zeroext i1 @scr_ffi_callback_settle()");
  expect(llvm).toContain("br i1 %escaped, label %escaped_cb, label %sane_cb");
  expect(llvm).toMatch(/escaped_cb:\n {2}ret double 0\.0\nsane_cb:/);
});

test("a native import call that may invoke a callback is bracketed", () => {
  const llvm = emitLlvmModule(callbackModule());
  const enter = llvm.indexOf("call void @scr_ffi_call_enter()");
  const call = llvm.indexOf("call double @sf_apply(");
  const leave = llvm.indexOf("call void @scr_ffi_call_leave()");
  expect(enter).toBeGreaterThanOrEqual(0);
  expect(call).toBeGreaterThan(enter);
  expect(leave).toBeGreaterThan(call);
});
