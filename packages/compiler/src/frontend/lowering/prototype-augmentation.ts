/* Members a linked module installs on a class's prototype.
 *
 * TypeScript lets an interface merge into a class declaration:
 *
 *   class Element { ... }
 *   interface Element { focus(): void }
 *
 * A package can then install the implementation at module evaluation:
 *
 *   Object.defineProperty(Element.prototype, "focus", {
 *     value: function (this: Element) { ... },
 *     configurable: true,
 *   });
 *
 * The member has no class declaration to lower, so a call on an instance
 * reaches it through a checked-dynamic read of the receiver. When the
 * installing module is part of the build and the member is installed once,
 * the function is the class's method: the class gains `%Element.focus`
 * lowered from the installed function, and calls dispatch to it directly.
 * A later write to the same prototype member marks it as observed, and the
 * existing prototype-view dispatch (class-callbacks.ts) answers those
 * calls. When the installing module is not linked nothing here runs, so
 * the member costs the class nothing: no method, no reflection entry, no
 * source text. */
import * as ts from "../ts7/adapter.js";
import { withoutParenthesesAsSatisfiesNonNull } from "../outer-expressions.js";
import { isThisParameter, paramShapes, type ParamShape } from "./call-signatures.js";
import type { ClassInfo } from "./lower-classes.js";
import type { Lowerer } from "./lowerer.js";
import { constantStringKey } from "./constant-keys.js";
import { DYN, type IrExpr, type IrType, typeEquals } from "../../ir/ir.js";
import { PoisonError } from "./lowerer.js";
import { locOf } from "../program.js";

/** Registers every prototype member a linked module installs once at its
 * top level. Runs after class collection and before any body lowers. */
export function registerPrototypeAugmentations(
  lowerer: Lowerer,
  parts: readonly { sf: ts.SourceFile }[],
): void {
  const installs = new Map<string, Install>();
  const seen = new Map<string, number>();
  for (const { sf } of parts) {
    if (sf.isDeclarationFile) continue;
    for (const stmt of sf.statements.nodes) {
      const call = definePropertyCallOf(lowerer, stmt);
      if (call === null) continue;
      const target = prototypeTargetOf(lowerer, call.arguments.nodes[0]!);
      if (target === null) continue;
      const name = memberNameOf(lowerer, call.arguments.nodes[1]!);
      if (name === null) continue;
      const descriptor = descriptorValueOf(call.arguments.nodes[2]!);
      if (descriptor === null) continue;
      const key = `${target.info.def.name}\0${name}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
      if (!installs.has(key)) installs.set(key, { info: target.info, name, ...descriptor, call });
    }
  }
  for (const [key, install] of installs) {
    const { info, name } = install;
    if (seen.get(key) !== 1) continue;
    if (info.def.runtime || info.builtinError || info.localClass || info.generic) continue;
    if (info.methods.has(name) || info.fields.has(name) || info.genericMethods?.has(name)) continue;
    const otherWrite = hasOtherWrite(lowerer, info, name, install.call, parts);
    const sig = memberSignature(lowerer, info, name, install.fn);
    if (sig === null) continue;
    // Class collection checked every override against the methods known
    // then; this member appeared after that. Every descendant that declares
    // its own method keeps the vtable slot this promotion creates, so its
    // ABI must be exactly the promoted one. A covariant return may be
    // legal TypeScript (`unknown` narrowed to `number`) while its native
    // ABI differs (dyn pointer vs double): a virtual call through the base
    // type would pass the wrong representation. There is no adapter here,
    // so such a program is refused rather than compiled unsafely.
    for (const descendant of lowerer.classes.values()) {
      if (descendant === info || !lowerer.isSubclassOf(descendant.def.name, info.def.name))
        continue;
      if (descendant.fields.has(name) || descendant.genericMethods?.has(name)) {
        lowerer.unsupported(
          "SC1090",
          descendant.decl ?? install.call,
          `installing '${name}' on '${info.def.name}' while '${descendant.def.name}' declares a conflicting field or generic method of that name`,
        );
      }
      const own = descendant.methods.get(name);
      if (own === undefined) continue;
      const sameAbi =
        !own.async &&
        !sig.async &&
        own.gen === undefined &&
        own.abstract !== true &&
        own.params.length === sig.params.length &&
        own.params.every((param, index) => typeEquals(param.type, sig.params[index]!.type)) &&
        typeEquals(own.ret, sig.ret);
      if (!sameAbi) {
        lowerer.unsupported(
          "SC1090",
          descendant.decl ?? install.call,
          `installing '${name}' on '${info.def.name}' while '${descendant.def.name}' overrides it with a different native signature`,
        );
      }
    }
    info.methods.set(name, sig);
    info.installedMethods ??= new Map();
    info.installedMethods.set(name, install.fn);
    info.installedMethodAttributes ??= new Map();
    info.installedMethodAttributes.set(name, {
      writable: install.writable,
      configurable: install.configurable,
    });
    const def = info.def;
    if (!def.methods?.includes(name)) (def.methods ??= []).push(name);
    // The member's body lowers with the class: the reachability scan ran
    // before this registration and could not see the member.
    const body = `%${info.def.name}.${name}`;
    lowerer.noteEdge(body);
    if (!lowerer.remainder && lowerer.reachable !== null)
      (lowerer.reachable as Set<string>).add(body);
    if (!def.prototypeNames?.includes(name)) (def.prototypeNames ??= []).push(name);
    // The member is never written again, so the class carries it: the
    // runtime installation would only add the same function twice. One the
    // program can replace keeps its installation, which the prototype view
    // reads.
    if (otherWrite) lowerer.observedInstalledMembers.add(`${info.def.name}\0${name}`);
    else lowerer.installedPrototypeDefines.add(install.call);
    // The prototype-write census recorded this install as an observation of
    // the member. It is the install itself, not a later change: drop the
    // entry when nothing else names it, so unmodified calls stay static.
    const sites = lowerer.methodAccessSites.get(name);
    if (sites !== undefined) {
      const otherSites = sites.filter((site) => site !== install.call);
      if (otherSites.length === 0) {
        lowerer.methodAccessSites.delete(name);
        if (lowerer.prototypeMethodAccesses.get(name) === install.call)
          lowerer.prototypeMethodAccesses.delete(name);
      }
    }
  }
}

interface Install {
  info: ClassInfo;
  name: string;
  fn: ts.FunctionExpression | ts.MethodDeclaration;
  writable: boolean;
  configurable: boolean;
  call: ts.CallExpression;
}

/** `Object.defineProperty(...)` with the global `Object`, three arguments
 * and the prototype of a program class. */
function definePropertyCallOf(lowerer: Lowerer, stmt: ts.Statement): ts.CallExpression | null {
  if (!ts.isExpressionStatement(stmt)) return null;
  const expr = withoutParenthesesAsSatisfiesNonNull(stmt.expression);
  if (
    !ts.isCallExpression(expr) ||
    expr.questionDotToken !== undefined ||
    expr.arguments.nodes.length !== 3 ||
    expr.arguments.nodes.some(ts.isSpreadElement)
  )
    return null;
  const callee = expr.expression;
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.questionDotToken !== undefined ||
    callee.name.text !== "defineProperty" ||
    !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== "Object" ||
    !lowerer.isStdlibGlobal(callee.expression, "Object")
  )
    return null;
  return expr;
}

/** The class whose prototype `expr` names (`C.prototype`). */
function prototypeTargetOf(lowerer: Lowerer, expr: ts.Expression): { info: ClassInfo } | null {
  const e = withoutParenthesesAsSatisfiesNonNull(expr);
  if (
    !ts.isPropertyAccessExpression(e) ||
    e.questionDotToken !== undefined ||
    e.name.text !== "prototype" ||
    !ts.isIdentifier(e.expression)
  )
    return null;
  const symbol = lowerer.resolveValueSymbol(e.expression);
  const decl = symbol?.valueDeclaration;
  if (decl === undefined || !ts.isClassDeclaration(decl)) return null;
  const info = lowerer.classes.get(lowerer.classNamer(decl));
  return info === undefined ? null : { info };
}

/** The member name a string literal or `const` string holds. */
function memberNameOf(lowerer: Lowerer, expr: ts.Expression): string | null {
  const e = withoutParenthesesAsSatisfiesNonNull(expr);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  return constantStringKey(lowerer, e);
}

/** The ToBoolean value a descriptor flag expression has in every run of
 * the program, or null when it is not a known constant. Parentheses,
 * assertions, `satisfies`, `!`, and the short-circuit operators over
 * constants keep their constant value; anything that can run code is
 * unknown. */
function constantBoolean(expr: ts.Expression): boolean | null {
  let e = expr;
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isTypeAssertion(e)
    ) {
      e = e.expression;
      continue;
    }
    break;
  }
  if (e.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (e.kind === ts.SyntaxKind.FalseKeyword || e.kind === ts.SyntaxKind.NullKeyword) return false;
  if (ts.isNumericLiteral(e)) return Number(e.text) !== 0;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text.length > 0;
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.ExclamationToken) {
    const operand = constantBoolean(e.operand);
    return operand === null ? null : !operand;
  }
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const left = constantBoolean(e.left);
      if (left === null) return null;
      const isAnd = op === ts.SyntaxKind.AmpersandAmpersandToken;
      if (left !== isAnd) return left;
      return constantBoolean(e.right);
    }
  }
  return null;
}

/** A literal that runs nothing when the descriptor is evaluated. */
function sideEffectFreeLiteral(expr: ts.Expression): boolean {
  const e = withoutParenthesesAsSatisfiesNonNull(expr);
  switch (e.kind) {
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.StringLiteral:
      return true;
    default:
      return ts.isNoSubstitutionTemplateLiteral(e);
  }
}

/** The installed function of a plain data descriptor, or null for
 * accessors, computed keys, enumerable members and non-function values. */
function descriptorValueOf(expr: ts.Expression): {
  fn: ts.FunctionExpression | ts.MethodDeclaration;
  writable: boolean;
  configurable: boolean;
} | null {
  const e = withoutParenthesesAsSatisfiesNonNull(expr);
  if (!ts.isObjectLiteralExpression(e)) return null;
  let value: ts.FunctionExpression | ts.MethodDeclaration | null = null;
  let writable = false;
  let configurable = false;
  for (const property of e.properties.nodes) {
    if (ts.isSpreadAssignment(property) || ts.isShorthandPropertyAssignment(property)) return null;
    if (ts.isAccessor(property)) return null;
    if (ts.isMethodDeclaration(property)) {
      if (property.asteriskToken !== undefined || property.name === undefined) return null;
      if (!ts.isIdentifier(property.name) && !ts.isStringLiteralLike(property.name)) return null;
      if (property.name.text !== "value") return null;
      value = property;
      continue;
    }
    if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name)) return null;
    const name = property.name.text;
    if (name === "get" || name === "set") return null;
    if (name === "value") {
      const fn = withoutParenthesesAsSatisfiesNonNull(property.initializer);
      if (!ts.isFunctionExpression(fn) || fn.name !== undefined || fn.asteriskToken !== undefined)
        return null;
      value = fn;
      continue;
    }
    // The other descriptor fields are evaluated when the call runs. The
    // promotion drops that evaluation, so an effectful expression keeps the
    // ordinary defineProperty lowering.
    if (name === "enumerable") {
      // An enumerable member is not modeled: only false promotes.
      if (constantBoolean(property.initializer) !== false) return null;
      continue;
    }
    if (name !== "configurable" && name !== "writable") {
      if (!sideEffectFreeLiteral(property.initializer)) return null;
      continue;
    }
    const flag = constantBoolean(property.initializer);
    if (flag === null) return null;
    if (name === "configurable") configurable = flag;
    else writable = flag;
  }
  return value === null ? null : { fn: value, writable, configurable };
}

/** The merged interface's call signature as the method's ABI. */
function memberSignature(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
  fn: ts.FunctionExpression | ts.MethodDeclaration,
): { params: ParamShape[]; ret: IrType; async?: true } | null {
  const decl = info.decl;
  if (decl === null || decl.name === undefined) return null;
  const classSymbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (classSymbol === undefined) return null;
  const instance = lowerer.checker.getDeclaredTypeOfSymbol(classSymbol);
  const property = lowerer.checker.getPropertyOfType(instance, name);
  if (property === undefined) return null;
  const propertyType = lowerer.checker.getTypeOfSymbolAtLocation(property, decl);
  const signatures = lowerer.checker.getCallSignatures(propertyType);
  if (signatures.length !== 1) return null;
  const signature = signatures[0]!;
  try {
    const params = paramShapes(
      lowerer,
      fn.parameters.nodes.filter((param) => !isThisParameter(param)),
      signature,
    );
    const mapped = lowerer.mapTypeOf(lowerer.checker.getReturnTypeOfSignature(signature));
    const ret = mapped === null ? DYN : mapped;
    const isAsync =
      fn.modifiers?.nodes.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true;
    return isAsync && ret.kind === "promise" ? { params, ret, async: true } : { params, ret };
  } catch (error) {
    if (error instanceof PoisonError) return null;
    throw error;
  }
}

/** A call of an installed member the program writes again: read the member
 * from the receiver at the call, as JavaScript does, and call what it
 * answers. The unmodified program keeps the direct static call. */
export function lowerObservedInstalledMemberCall(
  lowerer: Lowerer,
  call: ts.CallExpression,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (call.arguments.nodes.some(ts.isSpreadElement)) return null;
  const receiver = lowerer.lowerExpr(access.expression);
  const boxed = receiver.type.kind === "dyn" ? receiver : lowerer.coerceToExpected(receiver, DYN);
  if (boxed.type.kind !== "dyn") return null;
  const loc = locOf(call);
  // The receiver expression evaluates once; the member read and the call
  // both name the same value.
  const receiverLocal = lowerer.declareHiddenLocal("%installedReceiver", DYN);
  const receiverRef = (): IrExpr => ({
    kind: "varRef",
    localId: receiverLocal.id,
    type: DYN,
    loc,
  });
  const callee: IrExpr = {
    kind: "dynKeyGet",
    value: receiverRef(),
    key: { kind: "strLit", value: access.name.text, type: { kind: "string" }, loc },
    type: DYN,
    loc,
  };
  const invoked: IrExpr = {
    kind: "dynCall",
    callee,
    receiver: receiverRef(),
    calleeName: ts.getTextOfNode(access),
    args: call.arguments.nodes.map((argument) => lowerer.lowerExprExpecting(argument, DYN)),
    type: DYN,
    loc,
  };
  const resultType = lowerer.irTypeOf(call);
  const result =
    resultType.kind === "void" ? invoked : lowerer.coerceInto(call, invoked, resultType);
  return {
    kind: "seqExpr",
    stmts: [{ kind: "varDecl", localId: receiverLocal.id, init: boxed, loc }],
    result,
    type: result.type,
    loc,
  };
}

/** Whether the program names the same prototype member anywhere but at
 * its install: a read of the prototype slot, a replacement, a delete or a
 * second definition keeps the prototype-view dispatch. */
function hasOtherWrite(
  lowerer: Lowerer,
  info: ClassInfo,
  name: string,
  install: ts.CallExpression,
  parts: readonly { sf: ts.SourceFile }[],
): boolean {
  let found = false;
  for (const { sf } of parts) {
    if (found) break;
    if (sf.isDeclarationFile) continue;
    ts.walkPreorder(sf, (node) => {
      if (found) return "skip";
      if (ts.isCallExpression(node)) {
        if (node === install || !isObjectDefineProperty(lowerer, node)) return undefined;
        if (node.arguments.nodes.length !== 3) return undefined;
        const target = prototypeTargetOf(lowerer, node.arguments.nodes[0]!);
        if (target?.info === info && memberNameOf(lowerer, node.arguments.nodes[1]!) === name)
          found = true;
        return undefined;
      }
      if (
        (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        isAugmentedMemberWriteTarget(lowerer, node, info, name)
      )
        found = true;
      return undefined;
    });
  }
  return found;
}

function isObjectDefineProperty(lowerer: Lowerer, call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "defineProperty") return false;
  return (
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Object" &&
    lowerer.isStdlibGlobal(callee.expression, "Object")
  );
}

/** Whether `access` names `info.prototype.<name>`. */
function isAugmentedMemberWriteTarget(
  lowerer: Lowerer,
  access: ts.Expression,
  info: ClassInfo,
  name: string,
): boolean {
  if (ts.isPropertyAccessExpression(access)) {
    if (access.questionDotToken !== undefined || access.name.text !== name) return false;
  } else if (ts.isElementAccessExpression(access)) {
    if (memberNameOf(lowerer, access.argumentExpression) !== name) return false;
  } else return false;
  return prototypeTargetOf(lowerer, access.expression)?.info === info;
}
