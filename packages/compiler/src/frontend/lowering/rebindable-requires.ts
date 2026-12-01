/* CommonJS require bindings a module reassigns.
 *
 * `var React = require("react"); … React = { … }` is ordinary JavaScript:
 * the declaration is a `var`, so the binding is mutable and the assignment
 * replaces the module's value. tsgo's strict CommonJS modeling gives a
 * `require()` result the alias of an import, so the assignment is reported
 * as "cannot assign to … because it is an import" and the binding has no
 * storage. A top-level `var`/`let` the file assigns instead keeps its own
 * module global, checked-dynamic: the declaration still evaluates the
 * require (the dependency's run-once %init at its position) and stores the
 * module's value in that storage, and reads and writes of the binding alias
 * it. A `var` the file assigns inside a function (React's development
 * jsx-runtime does this in its IIFE) keeps the function's hoisted
 * checked-dynamic slot the same way. The stored value is the module's real
 * `module.exports` object, the one every require of it answers. An ES
 * import binding and a `const` require binding stay immutable, exactly as
 * Node makes them. */
import * as ts from "../ts7/adapter.js";
import { isJsSourceFile, requireSpecOf } from "../program.js";
import type { Lowerer } from "./lowerer.js";

/** JavaScript `var`/`let` declarations initialized from a `require()` call
 * whose binding an assignment in the same file writes, recorded for the
 * queries below: the module's top level, and a function body's `var`. */
export function collectRebindableRequireDecls(
  lowerer: Lowerer,
  sf: ts.SourceFile,
): Set<ts.VariableDeclaration> {
  const found = new Set<ts.VariableDeclaration>();
  if (!isJsSourceFile(sf)) return found;
  // Keyed by symbol, so a nested binding of the same name never stands in
  // for the outer one. The supported positions are the module's top level
  // (a module global) and a function body's `var` (the function-scoped
  // hoisted slot): React's development jsx-runtime reassigns the local its
  // IIFE declares from require("react"). A block-scoped `let` and a
  // declaration in a block at the module's top level keep the assignment's
  // existing named refusal.
  const bySymbol = new Map<ts.Symbol, ts.VariableDeclaration>();
  ts.walkPreorder(sf, (node) => {
    if (!ts.isVariableStatement(node)) return undefined;
    const flags = node.declarationList.flags;
    if ((flags & ts.NodeFlags.Const) !== 0) return undefined;
    if (
      !ts.isSourceFile(node.parent) &&
      (!insideFunctionBody(node) || (flags & ts.NodeFlags.Let) !== 0)
    )
      return undefined;
    for (const decl of node.declarationList.declarations.nodes) {
      if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue;
      if (requireSpecOf(decl.initializer, lowerer.checker) === null) continue;
      const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
      if (symbol !== undefined) bySymbol.set(symbol, decl);
    }
    return undefined;
  });
  if (bySymbol.size === 0) return found;
  ts.walkPreorder(sf, (node) => {
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isIdentifier(node.left)
    )
      return undefined;
    const symbol = lowerer.checker.getSymbolAtLocation(node.left);
    const decl = symbol === undefined ? undefined : bySymbol.get(symbol);
    if (decl !== undefined) found.add(decl);
    return undefined;
  });
  for (const decl of found) lowerer.rebindableRequireDecls.add(decl);
  return found;
}

/** Whether `node` sits inside a function body (an IIFE included). */
function insideFunctionBody(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (ts.isSourceFile(current)) return false;
    if (ts.isFunctionLike(current)) return true;
  }
  return false;
}

/** Whether `decl` is a require binding the program assigns. */
export function isRebindableRequireDecl(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  return lowerer.rebindableRequireDecls.has(decl);
}

/** The identifier read of a require binding the file reassigns, when `expr`
 * is such a read: its storage holds whatever the program stored, so every
 * member read or call through it is a checked-dynamic member read. */
export function reboundRequireBindingOf(
  lowerer: Lowerer,
  expr: ts.Expression,
): ts.Identifier | null {
  if (!ts.isIdentifier(expr)) return null;
  const decl = lowerer.checker
    .getSymbolAtLocation(expr)
    ?.declarations.find(ts.isVariableDeclaration);
  return decl !== undefined && isRebindableRequireDecl(lowerer, decl) ? expr : null;
}

/** Whether `node` reads a value out of a require binding the file
 * reassigns: the binding itself, a member read through it at any depth, or
 * a call/new whose callee is one. The checker types those expressions from
 * the module the declaration originally required, but the program's own
 * storage answers the read, so their value is `any`. */
export function readsReboundRequireValue(lowerer: Lowerer, node: ts.Node): boolean {
  let current: ts.Node = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isPropertyAccessExpression(current) ||
      ts.isElementAccessExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    if (ts.isCallExpression(current) || ts.isNewExpression(current)) {
      current = current.expression;
      continue;
    }
    break;
  }
  return ts.isIdentifier(current) && reboundRequireBindingOf(lowerer, current) !== null;
}
