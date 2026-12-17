/* node:punycode's ucs2 object: the one singleton every spelling answers, and
 * the whole-program fact a replacement of one of its methods needs.
 *
 * Node builds `ucs2 = { decode: ucs2decode, encode: ucs2encode }` once in
 * lib/punycode.js, so `punycode.ucs2.decode`, a named `import { ucs2 }` and a
 * const bound to either are the same object, and a program that replaces one
 * of its members changes what every later read and call answers. A method
 * READ lowers through the object (punycodeUcs2ObjectValue in the Lowerer), so
 * a replacement is read back. A direct call `punycode.ucs2.decode("a")` would
 * otherwise lower to the native entry point and keep running the original
 * after the replacement, which Node does not: the call reads the member off
 * the object first. That read costs the static tier, so it is taken only in a
 * program that replaces a member somewhere — the fact this module decides.
 *
 * The write is found from symbols, never from a spelling: the receiver must
 * be node:punycode's ucs2 object (the module member, the named import, or a
 * variable initialized with either, followed recursively) and the key must be
 * the literal "decode" or "encode". */
import * as ts from "../ts7/adapter.js";
import { strLit, varRef } from "../../ir/build.js";
import { DYN, type IrExpr, type SrcLoc } from "../../ir/ir.js";
import { withoutParenthesesTypeWrappers } from "../outer-expressions.js";
import { isAssignmentOperator, staticMemberKey } from "./builtin-member-writes.js";
import { lowerSpreadArgsCall } from "./call-arguments.js";
import { v8CalleeText } from "./expressions/narrowing.js";
import type { Lowerer } from "./lowerer.js";

/** The members of node:punycode's ucs2 object that a program calls
 * directly: `ucs2.decode(s)` and `ucs2.encode(cp)`. */
const REPLACEABLE_METHODS: ReadonlySet<string> = new Set(["decode", "encode"]);

/** Whether `expr` evaluates to node:punycode's ucs2 object: the module member
 * `punycode.ucs2`, the named import of `ucs2`, or a variable initialized with
 * either. */
export function isPunycodeUcs2ObjectExpr(lowerer: Lowerer, expr: ts.Expression): boolean {
  const value = withoutParenthesesTypeWrappers(expr);
  if (ts.isPropertyAccessExpression(value) && !value.questionDotToken) {
    const bi = lowerer.builtinMemberOf(value);
    return bi !== null && bi.module === "punycode" && bi.member === "ucs2";
  }
  // `punycode["ucs2"]` names the same singleton: the module member under a
  // literal key, which reads the namespace object the property access does.
  if (ts.isElementAccessExpression(value) && !value.questionDotToken)
    return (
      staticMemberKey(lowerer, value) === "ucs2" &&
      lowerer.builtinNamespaceModuleOf(value.expression) === "punycode"
    );
  if (!ts.isIdentifier(value)) return false;
  const imported = lowerer.builtinImportOf(value);
  if (imported !== null && imported.module === "punycode" && imported.member === "ucs2")
    return true;
  const decl = lowerer.checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (decl === undefined || !ts.isVariableDeclaration(decl) || decl.initializer === undefined)
    return false;
  return isPunycodeUcs2ObjectExpr(lowerer, decl.initializer);
}

/** Whether some source replaces or deletes `ucs2.decode` or `ucs2.encode` on
 * node:punycode's ucs2 object. Such a program's direct calls read the member
 * off the object, as Node's do; every other program keeps the native call.
 * Computed once per lowering pass. */
export function programReplacesPunycodeUcs2Method(lowerer: Lowerer): boolean {
  if (lowerer.replacesPunycodeUcs2Method !== null) return lowerer.replacesPunycodeUcs2Method;
  let found = false;
  /** Whether `target` is a write of one of the object's two methods. */
  const isMethodTarget = (target: ts.Expression): boolean => {
    const member = staticMemberKey(lowerer, target);
    if (member === null || !REPLACEABLE_METHODS.has(member)) return false;
    const receiver =
      ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)
        ? target.expression
        : undefined;
    return receiver !== undefined && isPunycodeUcs2ObjectExpr(lowerer, receiver);
  };
  const walk = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isBinaryExpression(node) &&
      isAssignmentOperator(node.operatorToken.kind) &&
      isMethodTarget(node.left)
    ) {
      found = true;
      return;
    }
    if (ts.isDeleteExpression(node) && isMethodTarget(node.expression)) {
      found = true;
      return;
    }
    ts.forEachChild(node, walk);
  };
  for (const sf of lowerer.program.getImplementationSourceFiles()) {
    if (sf.isDeclarationFile) continue;
    walk(sf);
    if (found) break;
  }
  lowerer.replacesPunycodeUcs2Method = found;
  return found;
}

/** A direct `ucs2.decode(...)` / `ucs2.encode(...)` call in a program that
 * replaces one of the pair: the call reads the member off the singleton at
 * the call and calls it with the singleton as `this`, exactly Node's method
 * call, so a replacement the program made runs. `asMethod` is false for a
 * receiverless spelling (`(0, named.decode)(s)`), which calls with no
 * receiver. */
export function lowerPunycodeUcs2MethodCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  decode: boolean,
  asMethod: boolean,
  loc: SrcLoc,
): IrExpr {
  const objectLocal = lowerer.declareHiddenLocal("%ucs2Object", DYN);
  const object = varRef(objectLocal.id, DYN, loc);
  const member: IrExpr = {
    kind: "dynKeyGet",
    key: strLit(decode ? "decode" : "encode", loc),
    value: object,
    type: DYN,
    loc,
  };
  const stmts = [
    {
      kind: "varDecl" as const,
      localId: objectLocal.id,
      init: lowerer.punycodeUcs2ObjectValue(loc),
      loc,
    },
  ];
  if (call.arguments.nodes.some((a) => ts.isSpreadElement(a))) {
    const spread = lowerSpreadArgsCall(lowerer, call, member, loc);
    if (spread?.kind === "dynCall")
      return {
        kind: "seqExpr",
        stmts,
        result: asMethod ? { ...spread, receiver: object } : spread,
        type: DYN,
        loc,
      };
    lowerer.unsupported("SC1090", call, "spread arguments in calls through 'unknown' values");
  }
  return {
    kind: "seqExpr",
    stmts,
    result: {
      kind: "dynCall",
      callee: member,
      ...(asMethod ? { receiver: object } : {}),
      calleeName: v8CalleeText(call.expression),
      args: call.arguments.nodes.map((a) => lowerer.lowerExprExpecting(a, DYN)),
      type: DYN,
      loc,
    },
    type: DYN,
    loc,
  };
}
