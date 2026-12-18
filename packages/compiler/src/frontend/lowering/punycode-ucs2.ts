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
import { stdlibGlobalNameOf } from "./surfaces.js";
import type { Lowerer } from "./lowerer.js";

/** The members of node:punycode's ucs2 object that a program calls
 * directly: `ucs2.decode(s)` and `ucs2.encode(cp)`. */
const REPLACEABLE_METHODS: ReadonlySet<string> = new Set(["decode", "encode"]);

/** Whether `expr` evaluates to node:punycode's ucs2 object: the module member
 * `punycode.ucs2`, the named import of `ucs2`, or a variable initialized with
 * either. `seen` is the caller's memo of bindings and their answer, so a scan
 * over many writes that share an alias chain resolves each binding once. */
export function isPunycodeUcs2ObjectExpr(
  lowerer: Lowerer,
  expr: ts.Expression,
  seen?: Map<ts.Symbol, boolean>,
): boolean {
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
  const symbol = lowerer.checker.getSymbolAtLocation(value);
  if (symbol === undefined) return false;
  const known = seen?.get(symbol);
  if (known !== undefined) return known;
  const decl = symbol.valueDeclaration;
  let result = false;
  if (decl !== undefined && ts.isVariableDeclaration(decl) && decl.initializer !== undefined) {
    // A binding that reaches itself (`const a = a`) answers false rather than
    // resolving forever.
    seen?.set(symbol, false);
    result = isPunycodeUcs2ObjectExpr(lowerer, decl.initializer, seen);
  }
  seen?.set(symbol, result);
  return result;
}

/** Whether some source replaces or deletes `ucs2.decode` or `ucs2.encode` on
 * node:punycode's ucs2 object. Such a program's direct calls read the member
 * off the object, as Node's do; every other program keeps the native call.
 * Computed once per lowering pass. */
export function programReplacesPunycodeUcs2Method(lowerer: Lowerer): boolean {
  if (lowerer.replacesPunycodeUcs2Method !== null) return lowerer.replacesPunycodeUcs2Method;
  let found = false;
  /** Binding -> whether it holds the ucs2 object. One memo for the whole scan:
   * a program whose writes share a long alias chain then resolves each binding
   * once instead of re-walking the chain for every write. */
  const aliases = new Map<ts.Symbol, boolean>();
  /** Whether `receiver` is the ucs2 object. */
  const isObject = (receiver: ts.Expression | undefined): boolean =>
    receiver !== undefined && isPunycodeUcs2ObjectExpr(lowerer, receiver, aliases);
  /** Whether `target` is a write of one of the object's two methods. */
  const isMethodTarget = (target: ts.Expression): boolean => {
    const member = staticMemberKey(lowerer, target);
    if (member === null || !REPLACEABLE_METHODS.has(member)) return false;
    const receiver =
      ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)
        ? target.expression
        : undefined;
    return isObject(receiver);
  };
  /** Whether `node` hands the object somewhere the scan cannot follow, so a
   * callee there may install a replacement this module cannot name. A call or
   * constructor argument, a returned or stored value, and an object or array
   * literal member all escape. */
  const escapes = (node: ts.Expression): boolean => {
    const parent = node.parent;
    if (parent === undefined) return false;
    // Object.assign({}, ucs2) and its kin only read the object: the call is a
    // mutator of its first argument, which is not the object here.
    const writerCall =
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && writerCallee(parent);
    if ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && !writerCall)
      return parent.arguments.nodes.some((arg) => !ts.isSpreadElement(arg) && arg === node);
    if (ts.isReturnStatement(parent) && parent.expression === node) return true;
    if (ts.isArrowFunction(parent) && parent.body === node) return true;
    if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) return true;
    if (ts.isPropertyAssignment(parent) && parent.initializer === node) return true;
    if (ts.isArrayLiteralExpression(parent)) return true;
    if (ts.isBinaryExpression(parent) && parent.right === node) return true;
    return false;
  };
  /** The calls that write a member of their first argument, as
   * builtin-member-writes.ts lists them. */
  const isWriteCall = (holder: string, method: string): boolean => {
    if (holder === "Object")
      return method === "defineProperty" || method === "defineProperties" || method === "assign";
    if (holder === "Reflect")
      return method === "defineProperty" || method === "set" || method === "deleteProperty";
    return false;
  };
  /** Whether `call` is a mutator call on the global Object or Reflect, whose
   * first argument is the target it writes. */
  const writerCallee = (call: ts.CallExpression | ts.NewExpression): boolean => {
    const callee = withoutParenthesesTypeWrappers(call.expression);
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return false;
    const holder = callee.expression.text;
    if (!isWriteCall(holder, callee.name.text)) return false;
    return stdlibGlobalNameOf(lowerer, callee.expression) === holder;
  };
  /** Whether `call` writes a member of the ucs2 object. The key a write names
   * is read when it is a literal and is unknown otherwise (a computed key, a
   * descriptor or source held in a variable), so such a call counts: it can
   * install either method. */
  const writesMethod = (call: ts.CallExpression): boolean => {
    const callee = withoutParenthesesTypeWrappers(call.expression);
    if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return false;
    const holder = callee.expression.text;
    const method = callee.name.text;
    if (!isWriteCall(holder, method)) return false;
    if (stdlibGlobalNameOf(lowerer, callee.expression) !== holder) return false;
    const args = call.arguments.nodes;
    if (!isObject(args[0])) return false;
    const key = args[1];
    const spelled = key === undefined ? undefined : withoutParenthesesTypeWrappers(key);
    if (spelled === undefined) return true;
    if (ts.isStringLiteral(spelled) || ts.isNoSubstitutionTemplateLiteral(spelled))
      return REPLACEABLE_METHODS.has(spelled.text);
    return true;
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
    if (ts.isCallExpression(node) && writesMethod(node)) {
      found = true;
      return;
    }
    // A value the scan cannot follow may reach code that installs a
    // replacement: a call or constructor that takes the object (outside a
    // write the scan recognizes), a returned or stored value. A later direct
    // call then reads the member off the object, as Node does, instead of
    // keeping the native entry point.
    if (ts.isExpression(node) && isPunycodeUcs2ObjectExpr(lowerer, node, aliases)) {
      const parent = node.parent;
      const writerArgument =
        parent !== undefined && ts.isCallExpression(parent) && writesMethod(parent);
      if (!writerArgument && escapes(node)) {
        found = true;
        return;
      }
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
