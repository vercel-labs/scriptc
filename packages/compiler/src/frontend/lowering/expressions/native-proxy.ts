import * as ts from "../../ts7/adapter.js";
import { locOf } from "../../program.js";
import { DYN, STRING, type IrExpr } from "../../../ir/ir.js";
import type { Lowerer } from "../lowerer.js";
import { classMethodValue } from "../class-method-values.js";
import { lowerDynObjectLiteral } from "./object-literals.js";

/** The trap names a Proxy handler may define. A class-instance handler's
 * traps are the class's methods of these names, its bases' included. */
const PROXY_TRAP_NAMES = [
  "get",
  "set",
  "has",
  "deleteProperty",
  "ownKeys",
  "getOwnPropertyDescriptor",
  "defineProperty",
  "getPrototypeOf",
  "setPrototypeOf",
  "isExtensible",
  "preventExtensions",
  "apply",
  "construct",
];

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
      // The native trap ABI passes live checked values. Contextual
      // ProxyHandler types include symbols, which this boundary
      // explicitly refuses; they must not force a copying record
      // parameter or an unboxable string|symbol closure signature.
      for (const param of callback.parameters.nodes) {
        if (ts.isIdentifier(param.name) && !param.type && !param.dotDotDotToken)
          lowerer.checkedCallbackParams.add(param);
      }
    }
  }
  let trapsObject: IrExpr | null = null;
  const inputs = args.map((arg, index) => {
    let value =
      index === 1 && ts.isObjectLiteralExpression(arg)
        ? lowerDynObjectLiteral(lowerer, arg)
        : ts.isObjectLiteralExpression(arg)
          ? lowerer.lowerExprExpecting(arg, DYN)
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
    // The runtime's Proxy constructor takes any object value as the target,
    // typed capsules included, and an untyped object or a class instance as
    // the handler. A class instance's methods are no runtime values, so the
    // construction passes them in a side table (dyn.proxyNewClass): one
    // unbound method value per trap the class or its bases declare, which
    // the runtime reads on every operation as GetMethod does, invoking them
    // with the instance itself as the receiver. A handler that reaches the
    // constructor as a reference to typed record storage cannot answer its
    // traps as method values, so it is refused here. Other typed values (a
    // union of records, say) are decided at run time.
    const typed = value.kind === "dynFrom" ? value.value.type : null;
    if (index === 1) {
      // A dynamically typed handler still names its class when the
      // construction sits in the handler expression itself, as the
      // memoization idiom `this.handler ??= new Handler()` does: the
      // field is only ever assigned by this same expression, so the
      // value is an instance of that one class.
      const found = new Set<string>();
      const walk = (node: unknown): void => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walk(item);
          return;
        }
        const rec = node as { kind?: string; className?: string };
        if (rec.kind === "new" && rec.className) found.add(rec.className);
        for (const v of Object.values(rec)) walk(v);
      };
      walk(value);
      if (found.size === 1 && trapsObject === null) {
        const info = lowerer.classes.get([...found][0]!);
        if (info) {
          const fields: { key: IrExpr; value: IrExpr }[] = [];
          for (const name of PROXY_TRAP_NAMES) {
            const thunk = classMethodValue(lowerer, arg, info, name, loc);
            if (!thunk) continue;
            fields.push({
              key: { kind: "strLit", value: name, type: STRING, loc },
              value: lowerer.coerceToExpected(thunk, DYN),
            });
          }
          trapsObject = { kind: "dynObjLit", fields, type: DYN, loc };
        }
      }
    }
    if (typed !== null) {
      if (
        index === 1 &&
        value.kind === "dynFrom" &&
        value.liveRef === true &&
        typed.kind === "record"
      )
        lowerer.unsupported(
          "SC1090",
          arg,
          "Proxy handlers whose traps have typed signatures",
          "declare each trap's parameters and result as 'any', for example get(target: any, key: string | symbol): any, so the handler is built as an untyped object",
        );
      if (index === 1) {
        // The handler's class is the one object type the value can be: a
        // bare class instance, or a union whose only object arm is one
        // class (the `handler ??= new Handler()` idiom, whose other arms
        // are nullish). A union of classes has no single answer at compile
        // time and keeps the runtime's forwarding behavior.
        const classNames: string[] = [];
        if (typed.kind === "object") classNames.push(typed.className);
        else if (typed.kind === "union") {
          for (const arm of lowerer.unions.get(typed.unionId)?.arms ?? []) {
            if (arm.kind === "object" && !classNames.includes(arm.className))
              classNames.push(arm.className);
          }
        }
        if (classNames.length === 1 && trapsObject === null) {
          const info = lowerer.classes.get(classNames[0]!);
          if (!info)
            lowerer.unsupported(
              "SC1090",
              arg,
              "Proxy handlers of a class the program does not compile",
            );
          const fields: { key: IrExpr; value: IrExpr }[] = [];
          for (const name of PROXY_TRAP_NAMES) {
            const thunk = classMethodValue(lowerer, arg, info, name, loc);
            if (!thunk) continue;
            fields.push({
              key: { kind: "strLit", value: name, type: STRING, loc },
              value: lowerer.coerceToExpected(thunk, DYN),
            });
          }
          trapsObject = { kind: "dynObjLit", fields, type: DYN, loc };
        }
      }
    }
    return value;
  });
  if (trapsObject)
    return {
      kind: "libCall",
      fn: "dyn.proxyNewClass",
      args: [...inputs, trapsObject],
      type: DYN,
      loc,
    };
  return { kind: "libCall", fn: "dyn.proxyNew", args: inputs, type: DYN, loc };
}
