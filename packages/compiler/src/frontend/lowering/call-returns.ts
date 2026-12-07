/* Whether a direct call's result can be a regex match array: a function the
 * program declares whose return expressions can carry one, directly or
 * through a binding or a forwarder. A regex split result returned from a
 * `string[]` function keeps its unmatched capture groups' undefined at the
 * call site this way, instead of the result falling back to the element
 * ABI alone.
 *
 * The walk reads expression kinds and binding initializers only: it never
 * evaluates array contents or maps a type, so a return expression with a
 * deeply nested type cannot recurse through the type mapper. The function's
 * return expressions are cached per function.
 *
 * This module reads only the AST and symbol resolvers, and imports the
 * binding-source index the element scan uses; it imports nothing from the
 * lowering. */

import * as ts from "../ts7/adapter.js";
import { bindingSourceFacts } from "./binding-sources.js";

const byFunction = new WeakMap<ts.Node, readonly ts.Expression[]>();

/** Whether the call's result can be a regex match array. `resolve` reads an
 * identifier's value symbol, `symbolAt` any node's symbol (a method name),
 * and `isCaptureArray` tells whether an expression itself builds one (a
 * regex split, `exec` or `match`). */
export function callReturnsCaptureArray(
  resolve: (ident: ts.Identifier) => ts.Symbol | null | undefined,
  symbolAt: (node: ts.Node) => ts.Symbol | undefined,
  isCaptureArray: (node: ts.Expression) => boolean,
  call: ts.CallExpression | ts.NewExpression,
): boolean {
  // A constructor builds its instance; it returns no array value here.
  if (!ts.isCallExpression(call)) return false;
  const fn = functionOf(calleeDeclaration(resolve, symbolAt, call.expression));
  return fn !== null && returnsCapture(fn, resolve, symbolAt, isCaptureArray, new Set());
}

/** Whether the local binding `ident` names can hold a regex match array:
 * its declaration's initializer, an assignment the scan models, or a value
 * that came through a forwarder. */
export function bindingMayBeCapture(
  resolve: (ident: ts.Identifier) => ts.Symbol | null | undefined,
  symbolAt: (node: ts.Node) => ts.Symbol | undefined,
  isCaptureArray: (node: ts.Expression) => boolean,
  ident: ts.Identifier,
): boolean {
  return valueMayBeCapture(ident, resolve, symbolAt, isCaptureArray, new Set());
}

function returnsCapture(
  fn: ts.FunctionLikeDeclaration,
  resolve: (ident: ts.Identifier) => ts.Symbol | null | undefined,
  symbolAt: (node: ts.Node) => ts.Symbol | undefined,
  isCaptureArray: (node: ts.Expression) => boolean,
  visited: Set<ts.Node>,
): boolean {
  if (visited.has(fn)) return false;
  visited.add(fn);
  for (const value of returnExpressions(fn))
    if (valueMayBeCapture(value, resolve, symbolAt, isCaptureArray, visited)) return true;
  return false;
}

/** Whether the value can be a regex match array: the expression itself, a
 * binding's value (its initializer or a write; an unmodelled write may be
 * one), a selected operand, a spread into a new array, or a call to a
 * function that returns one. */
function valueMayBeCapture(
  node: ts.Expression,
  resolve: (ident: ts.Identifier) => ts.Symbol | null | undefined,
  symbolAt: (node: ts.Node) => ts.Symbol | undefined,
  isCaptureArray: (node: ts.Expression) => boolean,
  visited: Set<ts.Node>,
): boolean {
  const e = withoutTypeWrappers(node);
  if (isCaptureArray(e)) return true;
  if (ts.isConditionalExpression(e))
    return (
      valueMayBeCapture(e.whenTrue, resolve, symbolAt, isCaptureArray, visited) ||
      valueMayBeCapture(e.whenFalse, resolve, symbolAt, isCaptureArray, visited)
    );
  if (ts.isBinaryExpression(e)) {
    const operator = e.operatorToken.kind;
    if (
      operator === ts.SyntaxKind.QuestionQuestionToken ||
      operator === ts.SyntaxKind.BarBarToken ||
      operator === ts.SyntaxKind.AmpersandAmpersandToken ||
      operator === ts.SyntaxKind.CommaToken
    )
      return (
        valueMayBeCapture(e.left, resolve, symbolAt, isCaptureArray, visited) ||
        valueMayBeCapture(e.right, resolve, symbolAt, isCaptureArray, visited)
      );
    return false;
  }
  if (ts.isArrayLiteralExpression(e))
    return e.elements.nodes.some(
      (element) =>
        ts.isSpreadElement(element) &&
        valueMayBeCapture(element.expression, resolve, symbolAt, isCaptureArray, visited),
    );
  if (ts.isIdentifier(e)) {
    if (visited.has(e)) return false;
    visited.add(e);
    const sources = bindingSourceFacts(resolve, e);
    if (sources === null) return false;
    // A write the sources cannot model may store a match array.
    if (sources.unknown) return true;
    return sources.values.some((value) =>
      valueMayBeCapture(value, resolve, symbolAt, isCaptureArray, visited),
    );
  }
  if (ts.isCallExpression(e) || ts.isNewExpression(e)) {
    const fn = functionOf(calleeDeclaration(resolve, symbolAt, e.expression));
    return fn !== null && returnsCapture(fn, resolve, symbolAt, isCaptureArray, visited);
  }
  return false;
}

function calleeDeclaration(
  resolve: (ident: ts.Identifier) => ts.Symbol | null | undefined,
  symbolAt: (node: ts.Node) => ts.Symbol | undefined,
  callee: ts.Expression,
): ts.Node | undefined {
  const value = withoutParens(callee);
  if (ts.isIdentifier(value)) return resolve(value)?.valueDeclaration;
  if (ts.isPropertyAccessExpression(value)) return symbolAt(value.name)?.valueDeclaration;
  if (ts.isFunctionExpression(value) || ts.isArrowFunction(value)) return value;
  return undefined;
}

/** The function a callee declaration names: a function or method
 * declaration, or the function a `const` binding's initializer holds. */
function functionOf(declaration: ts.Node | undefined): ts.FunctionLikeDeclaration | null {
  if (declaration === undefined) return null;
  if (
    ts.isFunctionDeclaration(declaration) ||
    ts.isFunctionExpression(declaration) ||
    ts.isArrowFunction(declaration) ||
    ts.isMethodDeclaration(declaration)
  )
    return declaration.body === undefined ? null : declaration;
  if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
    const initializer = withoutParens(declaration.initializer);
    if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) return initializer;
  }
  return null;
}

/** Every expression the function can return: its return statements, and an
 * expression-bodied arrow's body. Nested functions and classes return their
 * own values. */
function returnExpressions(fn: ts.FunctionLikeDeclaration): readonly ts.Expression[] {
  const cached = byFunction.get(fn);
  if (cached !== undefined) return cached;
  const body = fn.body;
  const values: ts.Expression[] = [];
  if (body === undefined) {
    // nothing
  } else if (!ts.isBlock(body)) {
    values.push(body);
  } else {
    const visit = (node: ts.Node): void => {
      if (node !== body && ts.isFunctionLike(node)) return;
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) return;
      if (ts.isReturnStatement(node)) {
        if (node.expression !== undefined) values.push(node.expression);
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
  }
  byFunction.set(fn, values);
  return values;
}

function withoutParens(expression: ts.Expression): ts.Expression {
  let value = expression;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  return value;
}

/** Parentheses, an `as`/`satisfies` wrapper and a non-null assertion leave
 * the value as it is. */
function withoutTypeWrappers(expression: ts.Expression): ts.Expression {
  let value = expression;
  for (;;) {
    if (ts.isParenthesizedExpression(value)) value = value.expression;
    else if (ts.isAsExpression(value)) value = value.expression;
    else if (ts.isSatisfiesExpression(value)) value = value.expression;
    else if (ts.isNonNullExpression(value)) value = value.expression;
    else return value;
  }
}
