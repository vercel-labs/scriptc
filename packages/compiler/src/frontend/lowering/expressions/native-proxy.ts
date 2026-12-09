import * as ts from "../../ts7/adapter.js";
import { locOf } from "../../program.js";
import { DYN, type IrExpr, type IrType } from "../../../ir/ir.js";
import type { Lowerer } from "../lowerer.js";
import type { ClassInfo } from "../lower-classes.js";
import { classPrototypeData } from "../class-prototypes.js";
import { lowerDynObjectLiteral } from "./object-literals.js";

/** These values must stay checked-native instead of being copied into the
 * target's inferred record layout, including hoisted and module bindings. */
export function isNativeProxyInitializer(
  lowerer: Lowerer,
  expression: ts.Expression | undefined,
): boolean {
  if (!expression) return false;
  while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
  return (
    ts.isNewExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    expression.expression.text === "Proxy" &&
    lowerer.isStdlibSymbol(lowerer.resolveValueSymbol(expression.expression) ?? undefined)
  );
}

/** The ECMAScript Proxy trap names. A class passed as a Proxy handler must
 * expose each one it declares as a method value on its prototype view, so
 * GetMethod reads it like any other member. */
const PROXY_TRAP_NAMES = [
  "getPrototypeOf",
  "setPrototypeOf",
  "isExtensible",
  "preventExtensions",
  "getOwnPropertyDescriptor",
  "defineProperty",
  "has",
  "get",
  "set",
  "deleteProperty",
  "ownKeys",
  "apply",
  "construct",
] as const;

/** Ensure a handler class's prototype data materializes the trap methods it
 * declares (and its bases'), so the handler's materialized view answers
 * GetMethod for every trap. Without this the view carries fields only and
 * every operation forwards as if the class had no traps. */
function ensureProxyHandlerPrototype(lowerer: Lowerer, info: ClassInfo, site: ts.Node): void {
  for (const name of PROXY_TRAP_NAMES) {
    if (!lowerer.prototypeMethodAccesses.has(name)) lowerer.noteMethodAccess(name, site);
  }
}

/**
 * Lower one `new Proxy` / `Proxy.revocable` argument. A fresh object literal
 * is the live target and stays a dynamic object; every other value converts
 * to the checked-dynamic tree, where a record or array keeps a live capsule
 * and a class instance its capsule identity.
 */
function lowerProxyArgument(
  lowerer: Lowerer,
  arg: ts.Expression,
  index: number,
  site: ts.Node,
): IrExpr {
  let value = ts.isObjectLiteralExpression(arg)
    ? index === 0
      ? lowerDynObjectLiteral(lowerer, arg)
      : lowerer.lowerExprExpecting(arg, DYN)
    : lowerer.lowerExpr(arg);
  if (value.type.kind !== "dyn" && lowerer.dynConvertible(value.type))
    value = lowerer.coerceToExpected(value, DYN);
  if (value.type.kind !== "dyn") {
    lowerer.unsupported(
      "SC1090",
      arg,
      "Proxy targets and handlers outside checked-native object storage",
    );
  }
  // A reference to typed storage arrives as its live capsule (dynFrom with
  // liveRef, or a class instance). Records, arrays and class instances stay
  // live so traps observe and mutate the program's own value; a class
  // handler's trap methods are materialized on its prototype data.
  if (value.kind === "dynFrom" && value.liveRef !== true) {
    const type = value.value.type;
    const referenceArm = (t: IrType): boolean =>
      t.kind === "record" ||
      t.kind === "array" ||
      t.kind === "object" ||
      (t.kind === "union" &&
        (lowerer.unions.get(t.unionId)?.arms.some(referenceArm) ?? false));
    if (type.kind !== "bytes" && referenceArm(type)) value = { ...value, liveRef: true };
  }
  if (index === 1 && value.kind === "dynFrom") {
    const objectArms = (type: IrType): { kind: "object"; className: string }[] =>
      type.kind === "object"
        ? [type]
        : type.kind === "union"
          ? (lowerer.unions.get(type.unionId)?.arms ?? []).filter(
              (arm): arm is { kind: "object"; className: string } => arm.kind === "object",
            )
          : [];
    for (const arm of objectArms(value.value.type)) {
      const info = lowerer.classes.get(arm.className);
      if (!info) continue;
      ensureProxyHandlerPrototype(lowerer, info, site);
      classPrototypeData(lowerer, info, locOf(site));
    }
  }
  return value;
}

export function lowerNativeProxy(lowerer: Lowerer, expr: ts.NewExpression): IrExpr {
  const loc = locOf(expr);
  const args = expr.arguments?.nodes ?? [];
  if (args.length !== 2 || args.some(ts.isSpreadElement))
    lowerer.noLowering("new Proxy with this argument list", expr);
  const handler = args[1]!;
  if (ts.isObjectLiteralExpression(handler)) {
    for (const prop of handler.properties.nodes) {
      const callback = ts.isMethodDeclaration(prop)
        ? prop
        : ts.isPropertyAssignment(prop) &&
            (ts.isFunctionExpression(prop.initializer) || ts.isArrowFunction(prop.initializer))
          ? prop.initializer
          : null;
      if (!callback) continue;
      if (!callback.type) lowerer.runtimeOptionalFunctionReturns.set(callback, DYN);
      // The native trap ABI passes the live target, key, value and
      // receiver. Contextual ProxyHandler types describe them statically
      // (a record target, a string|symbol key), and lowering a trap from
      // those types would copy a record target or box a symbol-key
      // closure signature; the parameters stay checked-dynamic so the trap
      // observes and mutates the values Node passes.
      for (const param of callback.parameters.nodes) {
        if (ts.isIdentifier(param.name) && !param.type && !param.dotDotDotToken)
          lowerer.checkedCallbackParams.add(param);
      }
    }
  }
  const inputs = args.map((arg, index) => lowerProxyArgument(lowerer, arg, index, expr));
  return { kind: "libCall", fn: "dyn.proxyNew", args: inputs, type: DYN, loc };
}

export function lowerNativeProxyRevocable(lowerer: Lowerer, call: ts.CallExpression): IrExpr {
  const loc = locOf(call);
  const args = call.arguments.nodes;
  if (args.length !== 2 || args.some(ts.isSpreadElement))
    lowerer.noLowering("Proxy.revocable with this argument list", call);
  const handler = args[1]!;
  if (ts.isObjectLiteralExpression(handler)) {
    for (const prop of handler.properties.nodes) {
      const callback = ts.isMethodDeclaration(prop)
        ? prop
        : ts.isPropertyAssignment(prop) &&
            (ts.isFunctionExpression(prop.initializer) || ts.isArrowFunction(prop.initializer))
          ? prop.initializer
          : null;
      if (!callback) continue;
      if (!callback.type) lowerer.runtimeOptionalFunctionReturns.set(callback, DYN);
      for (const param of callback.parameters.nodes) {
        if (ts.isIdentifier(param.name) && !param.type && !param.dotDotDotToken)
          lowerer.checkedCallbackParams.add(param);
      }
    }
  }
  const inputs = args.map((arg, index) => lowerProxyArgument(lowerer, arg, index, call));
  return { kind: "libCall", fn: "dyn.proxyRevocable", args: inputs, type: DYN, loc };
}
