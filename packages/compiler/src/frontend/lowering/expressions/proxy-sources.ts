import * as ts from "../../ts7/adapter.js";
import type { Lowerer } from "../lowerer.js";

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

/** Whether `expression` evaluates to a live Proxy identity: a `new Proxy`
 * construction, or an identifier bound by one. Typed lowering must not copy
 * such a value into the target's record layout — the copy would detach from
 * the proxy's traps. */
export function isProxyIdentitySource(
  lowerer: Lowerer,
  expression: ts.Expression | undefined,
): boolean {
  if (!expression) return false;
  let e = expression;
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isAssertionExpression(e)
    ) {
      e = e.expression as ts.Expression;
      continue;
    }
    break;
  }
  if (isNativeProxyInitializer(lowerer, e)) return true;
  if (!ts.isIdentifier(e)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(e);
  return symbol !== undefined && lowerer.proxyValueSymbols.has(symbol);
}

/** Whether `expression` is an object literal that spreads a Proxy identity
 * (`{ ...proxy }`): the copy must run the proxy's ownKeys, descriptor and
 * get traps at run time, so the literal builds as a checked-dynamic
 * object. */
export function spreadsProxyIdentity(
  lowerer: Lowerer,
  expression: ts.Expression | undefined,
): boolean {
  if (!expression) return false;
  let e = expression;
  while (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isNonNullExpression(e) ||
    ts.isAssertionExpression(e) ||
    ts.isSatisfiesExpression(e)
  ) {
    e = e.expression as ts.Expression;
  }
  return (
    ts.isObjectLiteralExpression(e) &&
    e.properties.nodes.some(
      (prop) => ts.isSpreadAssignment(prop) && isProxyIdentitySource(lowerer, prop.expression),
    )
  );
}
