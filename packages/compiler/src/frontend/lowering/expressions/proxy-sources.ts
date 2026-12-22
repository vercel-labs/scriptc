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

/** Whether `type` is the record `Proxy.revocable` returns (or a
 * structurally identical pair): an object with a `proxy` member and a
 * zero-argument `revoke` function. A parameter or helper result typed this
 * way is a revocable pair even when the declaration is not a direct
 * `Proxy.revocable` call. */
export function isRevocablePairType(lowerer: Lowerer, type: ts.Type | undefined): boolean {
  if (type === undefined || (type.flags & ts.TypeFlags.Object) === 0) return false;
  const checker = lowerer.checker;
  const proxy = checker.getPropertyOfType(type, "proxy");
  const revoke = checker.getPropertyOfType(type, "revoke");
  if (proxy === undefined || revoke === undefined) return false;
  const revokeType = checker.getTypeOfSymbol(revoke);
  if ((revokeType.flags & ts.TypeFlags.Object) === 0) return false;
  return checker
    .getCallSignatures(revokeType)
    .some((signature) => signature.getParameters().length === 0);
}

/** A value the compiler tracks as a live Proxy identity or as the record
 * `Proxy.revocable` returned. */
type ProxyValueShape = "identity" | "revocable" | null;

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let e = expression;
  for (;;) {
    if (
      ts.isParenthesizedExpression(e) ||
      ts.isAsExpression(e) ||
      ts.isNonNullExpression(e) ||
      ts.isAssertionExpression(e) ||
      ts.isSatisfiesExpression(e)
    ) {
      e = e.expression as ts.Expression;
      continue;
    }
    return e;
  }
}

/** Syntactic shape of `expression`, using the declaration/assignment
 * knowledge gathered so far. Runs before lowering, so it cannot consult the
 * lowering-time symbol sets. */
function proxyValueShape(
  lowerer: Lowerer,
  expression: ts.Expression,
  revocable: Set<ts.Symbol>,
  identity: Set<ts.Symbol>,
): ProxyValueShape {
  const e = unwrapExpression(expression);
  if (isNativeProxyInitializer(lowerer, e)) return "identity";
  // A helper call or member read the checker types as the revocable pair
  // (a `makePair()` result, a field of one) is a revocable source too.
  if (isRevocablePairType(lowerer, lowerer.typeOf(e))) return "revocable";
  if (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    e.expression.name.text === "revocable" &&
    ts.isIdentifier(e.expression.expression) &&
    lowerer.isStdlibGlobal(e.expression.expression, "Proxy")
  )
    return "revocable";
  if (
    ts.isPropertyAccessExpression(e) &&
    e.name.text === "proxy" &&
    e.questionDotToken === undefined &&
    proxyValueShape(lowerer, e.expression, revocable, identity) === "revocable"
  )
    return "identity";
  if (!ts.isIdentifier(e)) return null;
  const symbol = lowerer.checker.getSymbolAtLocation(e);
  if (isRevocablePairType(lowerer, lowerer.typeOf(e))) return "revocable";
  if (symbol === undefined) return null;
  if (revocable.has(symbol)) return "revocable";
  if (identity.has(symbol)) return "identity";
  return null;
}

function spreadsProxyIdentitySyntactically(
  lowerer: Lowerer,
  expression: ts.Expression,
  revocable: Set<ts.Symbol>,
  identity: Set<ts.Symbol>,
): boolean {
  const e = unwrapExpression(expression);
  return (
    ts.isObjectLiteralExpression(e) &&
    e.properties.nodes.some(
      (prop) =>
        ts.isSpreadAssignment(prop) &&
        proxyValueShape(lowerer, prop.expression, revocable, identity) === "identity",
    )
  );
}

/** Whether `expression` is a revocable pair: a direct Proxy.revocable
 * call, a binding of one, or any expression the checker types as the
 * revocable pair record (an `as unknown as Pair` cast included). */
export function isRevocablePairSource(
  lowerer: Lowerer,
  expression: ts.Expression | undefined,
): boolean {
  if (expression === undefined) return false;
  const e = unwrapExpression(expression);
  if (isRevocablePairType(lowerer, lowerer.typeOf(e))) return true;
  if (
    ts.isCallExpression(e) &&
    ts.isPropertyAccessExpression(e.expression) &&
    e.expression.name.text === "revocable" &&
    ts.isIdentifier(e.expression.expression) &&
    lowerer.isStdlibGlobal(e.expression.expression, "Proxy")
  )
    return true;
  if (!ts.isIdentifier(e)) return false;
  const symbol = lowerer.checker.getSymbolAtLocation(e);
  return symbol !== undefined && lowerer.proxyRevocableSymbols.has(symbol);
}

/** Every symbol a `=` write or a declaration fills with a Proxy-tainted
 * value: a Proxy identity, a `Proxy.revocable` record, a `proxy` member read
 * of one, or an object literal spreading one. Computed syntactically so the
 * module collector can give such a global checked-dynamic storage before any
 * statement lowers — destructuring assignments lower before the declarations
 * they write to. */
export function proxyTaintedAssignmentSymbols(lowerer: Lowerer, sf: ts.SourceFile): Set<ts.Symbol> {
  const cached = lowerer.proxyTaintedAssignmentSymbols.get(sf);
  if (cached !== undefined) return cached;
  const revocable = new Set<ts.Symbol>();
  const identity = new Set<ts.Symbol>();
  const tainted = new Set<ts.Symbol>();
  // A file that writes a Proxy-tainted value spells `Proxy`: asked as that
  // text fact, not as a read of the whole text, so a cache replaying a
  // comment-only edit can ask it again (a comment cannot change the answer).
  if (ts.sourceTextIncludes(sf, "Proxy")) {
    const symbolOf = (node: ts.Node): ts.Symbol | undefined =>
      lowerer.checker.getSymbolAtLocation(node) ?? undefined;
    const markTarget = (target: ts.Expression, shape: ProxyValueShape): void => {
      const e = unwrapExpression(target);
      if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        markTarget(e.left as ts.Expression, shape);
        return;
      }
      if (!ts.isIdentifier(e)) return;
      // A class-typed slot keeps its own contract: converting the Proxy
      // there reports the typed-slot diagnostic instead of storing it.
      if (lowerer.mapTypeOf(lowerer.typeOf(e))?.kind === "object") return;
      const symbol = symbolOf(e);
      if (symbol === undefined) return;
      tainted.add(symbol);
      lowerer.proxyTaintedSymbols.add(symbol);
      if (shape === "revocable") revocable.add(symbol);
      if (shape === "identity") identity.add(symbol);
    };
    const shapeOf = (expr: ts.Expression): ProxyValueShape =>
      proxyValueShape(lowerer, expr, revocable, identity);
    const destructuredTargets = (
      pattern: ts.ObjectLiteralExpression | ts.ArrayLiteralExpression,
      rhs: ts.Expression,
    ): void => {
      const rhsShape = shapeOf(rhs);
      const literal = unwrapExpression(rhs);
      if (ts.isObjectLiteralExpression(pattern)) {
        for (const el of pattern.properties.nodes) {
          if (ts.isSpreadAssignment(el)) {
            if (rhsShape === "revocable") markTarget(el.expression, "identity");
            continue;
          }
          const key = ts.isShorthandPropertyAssignment(el)
            ? el.name.text
            : !ts.isComputedPropertyName(el.name)
              ? el.name.text
              : null;
          if (key === null) continue;
          const target = (
            ts.isShorthandPropertyAssignment(el)
              ? el.name
              : ts.isPropertyAssignment(el)
                ? el.initializer
                : null
          ) as ts.Expression | null;
          if (target === null) continue;
          let shape: ProxyValueShape =
            key === "proxy" && rhsShape === "revocable" ? "identity" : null;
          if (shape === null && ts.isObjectLiteralExpression(literal)) {
            const source = literal.properties.nodes.find(
              (p) =>
                ts.isPropertyAssignment(p) &&
                !ts.isComputedPropertyName(p.name) &&
                p.name.text === key,
            );
            if (source !== undefined && ts.isPropertyAssignment(source))
              shape = shapeOf(source.initializer);
          }
          if (shape !== null) markTarget(target, shape);
        }
        return;
      }
      if (!ts.isArrayLiteralExpression(literal)) return;
      for (let i = 0; i < pattern.elements.nodes.length; i++) {
        const el = pattern.elements.nodes[i];
        const src = literal.elements.nodes[i];
        if (el === undefined || src === undefined) continue;
        const shape = shapeOf(src as ts.Expression);
        if (shape === null) continue;
        let target: ts.Expression | null = null;
        if (ts.isIdentifier(el)) target = el;
        else if (ts.isSpreadElement(el)) target = el.expression;
        else if (ts.isBinaryExpression(el) && el.operatorToken.kind === ts.SyntaxKind.EqualsToken)
          target = el.left as ts.Expression;
        if (target !== null) markTarget(target, shape);
      }
    };
    // Declarations and assignments feed each other (`let pair; pair =
    // Proxy.revocable(...); let p = pair.proxy`), so iterate to a stable
    // set; each pass only adds symbols.
    for (let pass = 0; pass < 4; pass++) {
      const before = tainted.size + revocable.size + identity.size;
      ts.walkPreorder(sf, (node) => {
        if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
          if (ts.isIdentifier(node.name)) {
            const shape = shapeOf(node.initializer);
            if (shape !== null) markTarget(node.name, shape);
            if (spreadsProxyIdentitySyntactically(lowerer, node.initializer, revocable, identity))
              markTarget(node.name, null);
            const e = unwrapExpression(node.initializer);
            if (
              ts.isPropertyAccessExpression(e) &&
              e.name.text === "proxy" &&
              shapeOf(e.expression) === "revocable"
            )
              markTarget(node.name, "identity");
          } else if (ts.isObjectBindingPattern(node.name)) {
            if (shapeOf(node.initializer) !== "revocable") return;
            for (const el of node.name.elements.nodes) {
              const key = el.propertyName ?? el.name;
              if (!(ts.isIdentifier(key) && key.text === "proxy")) continue;
              if (ts.isIdentifier(el.name)) markTarget(el.name, "identity");
            }
          }
          return;
        }
        if (ts.isCallExpression(node)) {
          // A proxy identity passed to an interface-typed parameter makes
          // that parameter keep the live value: its ABI turns
          // checked-dynamic, for this call and every other.
          const declaration = lowerer.checker.getResolvedSignature(node)?.declaration;
          if (declaration !== undefined && ts.isFunctionLike(declaration)) {
            const params = declaration.parameters.nodes.filter(
              (p) => !(ts.isIdentifier(p.name) && p.name.text === "this"),
            );
            node.arguments.nodes.forEach((argument, index) => {
              if (proxyValueShape(lowerer, argument, revocable, identity) !== "identity") return;
              const param = params[Math.min(index, params.length - 1)];
              if (param === undefined || !ts.isIdentifier(param.name) || param.dotDotDotToken)
                return;
              const symbol = symbolOf(param.name);
              if (symbol === undefined) return;
              tainted.add(symbol);
              lowerer.proxyTaintedSymbols.add(symbol);
            });
          }
          return;
        }
        if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
          return;
        if (ts.isObjectLiteralExpression(node.left) || ts.isArrayLiteralExpression(node.left)) {
          destructuredTargets(node.left, node.right);
          return;
        }
        if (!ts.isIdentifier(node.left)) return;
        const shape = shapeOf(node.right);
        if (shape !== null) markTarget(node.left, shape);
        else if (spreadsProxyIdentitySyntactically(lowerer, node.right, revocable, identity))
          markTarget(node.left, null);
      });
      if (tainted.size + revocable.size + identity.size === before) break;
    }
  }
  lowerer.proxyTaintedAssignmentSymbols.set(sf, tainted);
  return tainted;
}
