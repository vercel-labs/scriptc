import { describe, expect, test } from "vitest";
import {
  BOOL,
  DYN,
  F64,
  STRING,
  VOID,
  type IrFunction,
  type IrStmt,
  type SrcLoc,
} from "../../ir/ir.js";
import { numLit, strLit, varRef } from "../../ir/build.js";
import { retireStaticProtocolFallbacks } from "./static-protocol-fallbacks.js";
import type { Lowerer } from "./lowerer.js";

const loc: SrcLoc = { file: "main.ts", start: 0, end: 1 };

function fn(
  name: string,
  params: IrFunction["params"],
  returnType: IrFunction["returnType"],
  body: IrStmt[],
): IrFunction {
  return {
    name,
    params,
    returnType,
    locals: params.map((param) => ({
      id: param.localId,
      name: param.name,
      type: param.type,
      mutable: false,
    })),
    body,
    loc,
  };
}

/** A lowerer with one class A whose `run` is a method. */
function stubLowerer(): Lowerer {
  const info = {
    def: { name: "A", runtime: false, abstract: false },
    fields: new Map(),
    decl: null,
  };
  return {
    classes: new Map([["A", info]]),
    findMethodOn: (target: typeof info | null, name: string) =>
      target === info && name === "run"
        ? { declarer: info, sig: { params: [], ret: DYN, abstract: false } }
        : null,
  } as unknown as Lowerer;
}

function protocolProgram(methodHelper: IrFunction, reference = true): IrFunction[] {
  const dispatch = fn(
    "%dyn.class.protocol.0",
    [
      { localId: "p.0", name: "receiver", type: DYN },
      { localId: "p.calleeName", name: "calleeName", type: STRING },
    ],
    DYN,
    [
      {
        kind: "if",
        cond: {
          kind: "libCall",
          fn: "dyn.typedRefKeyIs",
          args: [varRef("p.0", DYN, loc), strLit("object:A", loc)],
          type: BOOL,
          loc,
        },
        then: [
          {
            kind: "return",
            value: {
              kind: "call",
              callee: "%A.run",
              args: [varRef("p.0", DYN, loc)],
              type: F64,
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
          kind: "call",
          callee: "%dyn.class.protocol.fallback.0",
          args: [varRef("p.0", DYN, loc), strLit("x.run", loc)],
          type: DYN,
          loc,
        },
        loc,
      },
    ],
  );
  const fallback = fn(
    "%dyn.class.protocol.fallback.0",
    [
      { localId: "p.0", name: "receiver", type: DYN },
      { localId: "p.calleeName", name: "calleeName", type: STRING },
    ],
    DYN,
    [
      {
        kind: "return",
        value: {
          kind: "dynCall",
          callee: {
            kind: "dynKeyGet",
            value: varRef("p.0", DYN, loc),
            key: strLit("run", loc),
            type: DYN,
            loc,
          },
          receiver: varRef("p.0", DYN, loc),
          calleeName: "x.run",
          calleeNameValue: varRef("p.calleeName", STRING, loc),
          args: [],
          type: DYN,
          loc,
        },
        loc,
      },
    ],
  );
  const main = fn("%main", [], VOID, [
    {
      kind: "exprStmt",
      expr: {
        kind: "dynFrom",
        value: varRef("a", { kind: "object", className: "A" }, loc),
        type: DYN,
        loc,
      },
      loc,
    },
    ...(reference
      ? [
          {
            kind: "exprStmt" as const,
            expr: {
              kind: "closure" as const,
              fnName: methodHelper.name,
              captures: [],
              type: { kind: "func" as const, params: [], ret: DYN },
              loc,
            },
            loc,
          },
        ]
      : []),
  ]);
  return [main, dispatch, fallback, methodHelper];
}

describe("retireStaticProtocolFallbacks", () => {
  test("a primitive boxed by a reachable generated method helper keeps the fallback", () => {
    const helper = fn("%method.value:%A.m", [], DYN, [
      {
        kind: "return",
        value: { kind: "dynFrom", value: numLit(1, loc), type: DYN, loc },
        loc,
      },
    ]);
    const functions = protocolProgram(helper);
    expect(retireStaticProtocolFallbacks(functions, stubLowerer())).toBe(0);
    const dispatch = functions.find((item) => item.name === "%dyn.class.protocol.0")!;
    expect(JSON.stringify(dispatch.body)).toContain("%dyn.class.protocol.fallback.0");
  });

  test("an unreachable generated helper does not keep the fallback", () => {
    const helper = fn("%method.value:%A.unused", [], DYN, [
      {
        kind: "return",
        value: { kind: "dynFrom", value: numLit(1, loc), type: DYN, loc },
        loc,
      },
    ]);
    const functions = protocolProgram(helper, false);
    // Nothing references the helper: it is not part of the program.
    expect(retireStaticProtocolFallbacks(functions, stubLowerer())).toBe(1);
    const dispatch = functions.find((item) => item.name === "%dyn.class.protocol.0")!;
    expect(JSON.stringify(dispatch.body)).not.toContain("%dyn.class.protocol.fallback.0");
  });
});
