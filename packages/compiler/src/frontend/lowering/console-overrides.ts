/* Console method replacement on the global console (`patch-console`).
 *
 * Compiled console calls go straight to the native writers and never look
 * the method up on the console object, so a package that replaces
 * `console.log` and friends (`console[method] = replacement`) would keep
 * running the native writers. A program that writes any console member gets
 * one checked-dynamic override map: a write stores the replacement there, a
 * member read answers the override or the native method the console handle
 * has, and a direct console call branches at run time —
 *
 *   const override = overrideGet(name);
 *   if (override !== undefined && override !== consoleNative[name]) {
 *     override(...arguments)
 *   } else {
 *     <the direct native call>
 *   }
 *
 * — so a patched method runs while it is installed and the native call
 * resumes as soon as the program restores the members it saved (the saved
 * value IS the native method value, which the runtime hands out once per
 * member). This covers every console method, including the non-output ones
 * whose native value refuses a call through the value, because the native
 * branch keeps the direct lowering.
 *
 * The map is compiler-owned program state; the runtime console object is
 * unchanged, so no runtime export is added. Reads and calls through a
 * NAME (`console.log`, `console[name]`) see the override; a console object
 * carried through an untyped alias does not consult the map. */
import {
  BOOL,
  DYN,
  VOID,
  type IrExpr,
  type IrFunction,
  type IrStmt,
  type IrType,
  type SrcLoc,
} from "../../ir/ir.js";
import { dynUndefinedExpr, strLit, varRef } from "../../ir/build.js";
import type { Lowerer } from "./lowerer.js";
import { dynArgumentPack } from "./call-arguments.js";
import * as ts from "../ts7/adapter.js";
import { locOf } from "../program.js";

const OVERRIDES = "%g.consoleOverrides";
const READY = "%g.consoleOverridesReady";
const GET_HELPER = "%console.overrideGet";
const SET_HELPER = "%console.overrideSet";

function globals(lowerer: Lowerer): void {
  const want = (id: string, name: string, type: IrType): void => {
    if (lowerer.globalsList.some((g) => g.id === id)) return;
    lowerer.globalsList.push({ id, name, type, mutable: true });
  };
  want(OVERRIDES, "console override map", DYN);
  want(READY, "console override map ready", BOOL);
}

function nativeConsole(loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "console.native", args: [], type: DYN, loc };
}

function keyGet(value: IrExpr, key: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "dynKeyGet", value, key, type: DYN, loc };
}

function isUndefined(value: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "dynTest", test: "undefined", value, type: BOOL, loc };
}

function sameValue(left: IrExpr, right: IrExpr, loc: SrcLoc): IrExpr {
  return { kind: "libCall", fn: "dyn.sameValue", args: [left, right], type: BOOL, loc };
}

/** `%console.overrideGet(key)` — the stored replacement, or undefined. */
function overrideGet(lowerer: Lowerer, loc: SrcLoc): void {
  if (lowerer.liftedFnNamed(GET_HELPER) !== undefined) {
    lowerer.noteEdge(GET_HELPER);
    return;
  }
  globals(lowerer);
  const key: IrExpr = varRef("key", DYN, loc);
  const fn: IrFunction = {
    name: GET_HELPER,
    params: [{ localId: "key", name: "key", type: DYN }],
    locals: [{ id: "key", name: "key", type: DYN, mutable: false }],
    returnType: DYN,
    body: [
      {
        kind: "if",
        cond: varRef(READY, BOOL, loc),
        then: [
          {
            kind: "return",
            value: keyGet(varRef(OVERRIDES, DYN, loc), key, loc),
            loc,
          },
        ],
        else_: null,
        loc,
      },
      { kind: "return", value: dynUndefinedExpr(loc), loc },
    ],
    loc,
  };
  lowerer.liftedFns.push(fn);
  lowerer.shareHelper(fn);
  lowerer.noteEdge(GET_HELPER);
}

function overrideGetCall(lowerer: Lowerer, key: IrExpr, loc: SrcLoc): IrExpr {
  overrideGet(lowerer, loc);
  return { kind: "call", callee: GET_HELPER, args: [key], type: DYN, loc };
}

/** `%console.overrideSet(key, value)`. The map is created on the first
 * write, so a read before it answers undefined without touching storage. */
function overrideSet(lowerer: Lowerer, key: IrExpr, value: IrExpr, loc: SrcLoc): IrStmt {
  if (lowerer.liftedFnNamed(SET_HELPER) === undefined) {
    globals(lowerer);
    const fn: IrFunction = {
      name: SET_HELPER,
      params: [
        { localId: "key", name: "key", type: DYN },
        { localId: "value", name: "value", type: DYN },
      ],
      locals: [
        { id: "key", name: "key", type: DYN, mutable: false },
        { id: "value", name: "value", type: DYN, mutable: false },
      ],
      returnType: VOID,
      body: [
        {
          kind: "if",
          cond: varRef(READY, BOOL, loc),
          then: [],
          else_: [
            {
              kind: "assign",
              localId: OVERRIDES,
              value: { kind: "dynObjLit", type: DYN, loc },
              loc,
            },
            {
              kind: "assign",
              localId: READY,
              value: { kind: "boolLit", value: true, type: BOOL, loc },
              loc,
            },
          ],
          loc,
        },
        {
          kind: "exprStmt",
          expr: {
            kind: "libCall",
            fn: "dyn.keySetComputed",
            args: [varRef(OVERRIDES, DYN, loc), varRef("key", DYN, loc), varRef("value", DYN, loc)],
            type: VOID,
            loc,
          },
          loc,
        },
      ],
      loc,
    };
    lowerer.liftedFns.push(fn);
    lowerer.shareHelper(fn);
  }
  lowerer.noteEdge(SET_HELPER);
  return {
    kind: "exprStmt",
    expr: {
      kind: "call",
      callee: SET_HELPER,
      args: [key, lowerer.coerceToExpected(value, DYN)],
      type: VOID,
      loc,
    },
    loc,
  };
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/** Whether the program writes a member of the global console somewhere:
 * `console.log = replacement`, `console[method] = replacement`. Cached. */
export function programPatchesConsole(lowerer: Lowerer): boolean {
  if (lowerer.consolePatched !== null) return lowerer.consolePatched;
  let found = false;
  const isConsole = (expr: ts.Expression): boolean => lowerer.isStdlibGlobal(expr, "console");
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (found) break;
    if (sf.isDeclarationFile) continue;
    ts.walkPreorder(sf, (node) => {
      if (found) return "stop";
      if (
        ts.isBinaryExpression(node) &&
        isAssignmentOperator(node.operatorToken.kind) &&
        (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
        !node.left.questionDotToken &&
        isConsole(node.left.expression)
      ) {
        found = true;
        return "stop";
      }
      return undefined;
    });
  }
  lowerer.consolePatched = found;
  return found;
}

/** Whether `target`, the left side of an assignment, writes a member of the
 * global console the override map models. */
export function isConsoleMemberTarget(
  lowerer: Lowerer,
  target: ts.PropertyAccessExpression | ts.ElementAccessExpression,
): boolean {
  if (target.questionDotToken) return false;
  return lowerer.isStdlibGlobal(target.expression, "console") && programPatchesConsole(lowerer);
}

/** The member key of `target` as a checked-dynamic value (the runtime
 * converts it to a property key with Node's ToString rule). */
export function consoleMemberKey(lowerer: Lowerer, target: ts.Expression): IrExpr {
  if (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.name))
    return lowerer.coerceToExpected(strLit(target.name.text, locOf(target)), DYN);
  const argument = (target as ts.ElementAccessExpression).argumentExpression;
  return lowerer.lowerExprExpecting(argument, DYN);
}

/** `console.name = value` / `console[key] = value` lowered as an
 * expression: the assignment's value is the right-hand side, as in JS. */
export function consoleMemberWriteExpr(
  lowerer: Lowerer,
  target: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  value: ts.Expression,
  loc: SrcLoc,
): IrExpr {
  // The key evaluates before the value, as `console[key] = value` does.
  const key = lowerer.declareHiddenLocal("%consoleKey", DYN);
  const keyRef = (): IrExpr => varRef(key.id, DYN, loc);
  const lowered = lowerer.lowerExpr(value);
  const held = lowerer.declareHiddenLocal("%consoleWrite", lowered.type);
  const reference = (): IrExpr => varRef(held.id, lowered.type, loc);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: key.id, init: consoleMemberKey(lowerer, target), loc },
      { kind: "varDecl", localId: held.id, init: lowered, loc },
      overrideSet(lowerer, keyRef(), reference(), loc),
    ],
    result: reference(),
    type: lowered.type,
    loc,
  };
}

/** A console member read: the override when installed, the handle's native
 * member otherwise. */
export function consoleMemberRead(lowerer: Lowerer, key: IrExpr, loc: SrcLoc): IrExpr {
  const held = lowerer.declareHiddenLocal("%consoleKey", DYN);
  const keyRef = (): IrExpr => varRef(held.id, DYN, loc);
  const ov = lowerer.declareHiddenLocal("%consoleOverride", DYN);
  const ovRef = (): IrExpr => varRef(ov.id, DYN, loc);
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: held.id, init: key, loc },
      { kind: "varDecl", localId: ov.id, init: overrideGetCall(lowerer, keyRef(), loc), loc },
    ],
    result: {
      kind: "ternary",
      cond: isUndefined(ovRef(), loc),
      then: keyGet(nativeConsole(loc), keyRef(), loc),
      else_: ovRef(),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}

/** A direct console method call in a program that patches console: call the
 * installed replacement, or run the native lowering when the member holds
 * the native method (never patched, or restored). */
export function consoleMemberCall(
  lowerer: Lowerer,
  member: string,
  call: ts.CallExpression,
  native: () => IrExpr,
  loc: SrcLoc,
): IrExpr {
  const key = lowerer.coerceToExpected(strLit(member, loc), DYN);
  const ov = lowerer.declareHiddenLocal("%consoleOverride", DYN);
  const ovRef = (): IrExpr => varRef(ov.id, DYN, loc);
  const { stmts, pack } = dynArgumentPack(lowerer, call.arguments?.nodes ?? [], loc, {
    blame: call,
  });
  const dispatch: IrStmt = {
    kind: "block",
    body: [
      ...stmts,
      {
        kind: "exprStmt",
        expr: {
          kind: "dynCall",
          callee: ovRef(),
          receiver: nativeConsole(loc),
          calleeName: `console.${member}`,
          args: [pack()],
          spreads: [{ arg: 0, what: "a replaced console method's arguments" }],
          type: DYN,
          loc,
        },
        loc,
      },
    ],
    loc,
  };
  return {
    kind: "seqExpr",
    stmts: [
      { kind: "varDecl", localId: ov.id, init: overrideGetCall(lowerer, key, loc), loc },
      {
        kind: "if",
        cond: {
          kind: "logical",
          op: "&&",
          left: {
            kind: "unary",
            op: "!",
            operand: isUndefined(ovRef(), loc),
            type: BOOL,
            loc,
          },
          right: {
            kind: "unary",
            op: "!",
            operand: sameValue(ovRef(), keyGet(nativeConsole(loc), key, loc), loc),
            type: BOOL,
            loc,
          },
          type: BOOL,
          loc,
        },
        then: [dispatch],
        else_: [{ kind: "exprStmt", expr: native(), loc }],
        loc,
      },
    ],
    result: { kind: "libCall", fn: "console.noop", args: [], type: VOID, loc },
    type: VOID,
    loc,
  };
}
