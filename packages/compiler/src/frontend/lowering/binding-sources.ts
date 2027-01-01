/* The one-hop value provenance the optional-element scan follows for a local
 * binding: its declaration's initializer and every value a later write can
 * store. A `let` reassigned from several places contributes each one, so a
 * regex split result's possible-undefined entries stay with that value
 * whether the binding took it in the declaration or from an assignment.
 * The facts are cached per declaring file, with one walk for every binding
 * the scan asks about.
 *
 * This module reads only the AST and a symbol resolver, and imports nothing
 * from the lowering: a file's index is shared by every query and the scan
 * runs inside the program's own lowering. */

import * as ts from "../ts7/adapter.js";

export interface BindingSourceFacts {
  /** Expressions the binding's value can be: the declaration's initializer
   * and each plain or nullish assignment's right-hand side. */
  values: ts.Expression[];
  /** A write whose value is not one of `values` (a compound assignment,
   * ++/--, a for-of/for-in head, a destructuring target). */
  unknown: boolean;
}

const byFile = new WeakMap<ts.SourceFile, Map<ts.Symbol, BindingSourceFacts>>();

/** The values the local binding `ident` names can hold, or null when it is
 * not a single-identifier variable declaration (a parameter, a destructured
 * binding, an import, an unresolvable name). */
export function bindingSourceFacts(
  resolve: (ident: ts.Identifier) => ts.Symbol | null | undefined,
  ident: ts.Identifier,
): BindingSourceFacts | null {
  const symbol = resolve(ident);
  const decl = symbol === null || symbol === undefined ? undefined : symbol.valueDeclaration;
  if (symbol === null || symbol === undefined || decl === undefined) return null;
  if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return null;
  const file = ts.getSourceFileOfNode(decl);
  let index = byFile.get(file);
  if (index === undefined) {
    index = indexBindings(file, resolve);
    byFile.set(file, index);
  }
  return index.get(symbol) ?? null;
}

function indexBindings(
  file: ts.SourceFile,
  resolve: (ident: ts.Identifier) => ts.Symbol | null | undefined,
): Map<ts.Symbol, BindingSourceFacts> {
  const index = new Map<ts.Symbol, BindingSourceFacts>();
  const facts = (symbol: ts.Symbol): BindingSourceFacts => {
    let entry = index.get(symbol);
    if (entry === undefined) {
      entry = { values: [], unknown: false };
      index.set(symbol, entry);
    }
    return entry;
  };
  /** A write target: an identifier is one value, a pattern can name any of
   * its bindings and nothing says which value the pattern stores. */
  const markTarget = (target: ts.Expression): void => {
    let value = target;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    const symbol = ts.isIdentifier(value) ? (resolve(value) ?? null) : null;
    if (symbol !== null) {
      facts(symbol).unknown = true;
      return;
    }
    if (!ts.isArrayLiteralExpression(value) && !ts.isObjectLiteralExpression(value)) return;
    const walk = (node: ts.Node): void => {
      const named = ts.isIdentifier(node) ? (resolve(node) ?? null) : null;
      if (named !== null) facts(named).unknown = true;
      else ts.forEachChild(node, walk);
    };
    walk(value);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const symbol = resolve(node.name);
      if (symbol !== null && symbol !== undefined)
        facts(symbol).values.push(assignedValue(node.initializer));
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator < ts.SyntaxKind.FirstAssignment || operator > ts.SyntaxKind.LastAssignment) {
        ts.forEachChild(node, visit);
        return;
      }
      const target = withoutParens(node.left);
      const symbol = ts.isIdentifier(target) ? (resolve(target) ?? null) : null;
      if (symbol === null) {
        if (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target))
          markTarget(target);
      } else if (
        operator === ts.SyntaxKind.EqualsToken ||
        operator === ts.SyntaxKind.QuestionQuestionEqualsToken ||
        operator === ts.SyntaxKind.BarBarEqualsToken ||
        operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken
      ) {
        facts(symbol).values.push(assignedValue(node.right));
      } else {
        facts(symbol).unknown = true;
      }
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      markTarget(node.operand as ts.Expression);
    } else if (
      (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    ) {
      markTarget(node.initializer as ts.Expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return index;
}

/** `x = y = expr` assigns `expr` to both bindings: follow the chain so a
 * source is the value, not the inner assignment expression. */
function assignedValue(expression: ts.Expression): ts.Expression {
  let value = expression;
  for (;;) {
    value = withoutParens(value);
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      value = value.right;
    else return value;
  }
}

function withoutParens(expression: ts.Expression): ts.Expression {
  let value = expression;
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  return value;
}
