import * as ts from "../ts7/adapter.js";
import { withoutParenthesesAsSatisfiesNonNull } from "../outer-expressions.js";
import { isJsSourceFile } from "../program.js";
import type { Lowerer } from "./lowerer.js";

/** Whether the expression is a function value that never reads `this`: an
 * arrow (a lexical one), or a function expression or a top-level function
 * declaration whose body ignores its receiver. */
export function declInitializerIsReceiverFree(lowerer: Lowerer, expr: ts.Expression): boolean {
  const value = withoutParenthesesAsSatisfiesNonNull(expr);
  if (ts.isArrowFunction(value)) return true;
  if (ts.isFunctionExpression(value)) return !functionReadsOwnReceiver(value);
  if (ts.isIdentifier(value)) {
    const declaration = lowerer.resolveValueSymbol(value)?.valueDeclaration;
    return (
      declaration !== undefined &&
      ts.isFunctionDeclaration(declaration) &&
      !isJsSourceFile(ts.getSourceFileOfNode(declaration)) &&
      !functionReadsOwnReceiver(declaration)
    );
  }
  return false;
}

/** The receiver-free function fields of a direct call's result: the callee is
 * a declared function whose every return is the same `const` record literal
 * (or the one inline literal) whose function fields ignore `this`. Lets a
 * caller of `const app = runApp(...)` adapt those fields without a dynamic
 * receiver; provenance through other aliases is not chased. */
export function callReturnsReceiverFreeRecord(
  lowerer: Lowerer,
  call: ts.CallExpression,
): ReadonlySet<string> | null {
  const callee = withoutParenthesesAsSatisfiesNonNull(call.expression);
  if (!ts.isIdentifier(callee)) return null;
  const declaration = lowerer.resolveValueSymbol(callee)?.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isFunctionDeclaration(declaration) ||
    declaration.body === undefined ||
    declaration.asteriskToken !== undefined ||
    declaration.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true
  )
    return null;
  const returned: {
    literal: ts.ObjectLiteralExpression;
    binding: ts.VariableDeclaration | null;
  }[] = [];
  let refused = false;
  const visit = (node: ts.Node): void => {
    if (refused) return;
    if (node !== declaration && ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) {
      if (node.expression === undefined) {
        refused = true;
        return;
      }
      const value = withoutParenthesesAsSatisfiesNonNull(node.expression);
      let literal: ts.ObjectLiteralExpression | null = null;
      let binding: ts.VariableDeclaration | null = null;
      if (ts.isObjectLiteralExpression(value)) {
        literal = value;
      } else if (ts.isIdentifier(value)) {
        const local = lowerer.resolveValueSymbol(value)?.valueDeclaration;
        if (
          local !== undefined &&
          ts.isVariableDeclaration(local) &&
          local.initializer !== undefined &&
          (ts.getCombinedNodeFlags(local) & ts.NodeFlags.Const) !== 0
        ) {
          const init = withoutParenthesesAsSatisfiesNonNull(local.initializer);
          if (ts.isObjectLiteralExpression(init)) {
            literal = init;
            binding = local;
          }
        }
      }
      if (literal === null) refused = true;
      else returned.push({ literal, binding });
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(declaration.body);
  if (refused || returned.length === 0) return null;
  const first = returned[0]!;
  if (
    !returned.every((entry) =>
      entry.binding !== null ? entry.binding === first.binding : entry.literal === first.literal,
    )
  )
    return null;
  if (first.binding !== null && recordBindingIsRewritten(lowerer, first.binding)) return null;
  const fields = new Set<string>();
  for (const property of first.literal.properties.nodes) {
    let name: string | null = null;
    let value: ts.Expression | null = null;
    if (ts.isPropertyAssignment(property)) {
      name = ts.isIdentifier(property.name)
        ? property.name.text
        : ts.isStringLiteral(property.name)
          ? property.name.text
          : null;
      value = property.initializer;
    } else if (ts.isShorthandPropertyAssignment(property)) {
      const shorthanded = property.name;
      name =
        ts.isIdentifier(shorthanded) && typeof shorthanded.text === "string"
          ? shorthanded.text
          : null;
      value = shorthanded as unknown as ts.Expression;
    } else {
      return null;
    }
    if (name === null || value === null) return null;
    if (declInitializerIsReceiverFree(lowerer, value)) fields.add(name);
  }
  return fields.size === 0 ? null : fields;
}

/** The bindings of `sf` something writes or whose members something writes
 * (`rec.field = ...`, `delete rec.field`, `rec.field++`, `Object.assign(rec,
 * ...)`, and the reflection forms that can replace a member), computed once
 * per file. A record width copy's receiver-free field provenance describes
 * the value the initializer stored; a binding something can rewrite before
 * the copy no longer answers for the value read there. Aliasing through
 * another binding is not chased. Cached on the lowerer, which owns the
 * program's lifetime. */
function rewrittenBindingSymbols(lowerer: Lowerer, sf: ts.SourceFile): Set<ts.Symbol> {
  const cached = lowerer.rewrittenBindingSymbolsByFile.get(sf);
  if (cached !== undefined) return cached;
  const written = new Set<ts.Symbol>();
  const bindingOf = (node: ts.Expression): ts.Symbol | undefined => {
    let value = node;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value))
      value = value.expression;
    return ts.isIdentifier(value) ? lowerer.checker.getSymbolAtLocation(value) : undefined;
  };
  const note = (node: ts.Expression): void => {
    const symbol = bindingOf(node);
    if (symbol !== undefined) written.add(symbol);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment)
        note(node.left);
    } else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    ) {
      note(node.operand);
    } else if (ts.isDeleteExpression(node)) {
      note(node.expression);
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text;
      if (
        name === "assign" ||
        name === "defineProperty" ||
        name === "setPrototypeOf" ||
        name === "set"
      ) {
        const target = node.arguments.nodes[0];
        if (target !== undefined) note(target);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  lowerer.rewrittenBindingSymbolsByFile.set(sf, written);
  return written;
}

/** Whether anything in the declaration's source file writes the binding or a
 * member of it. */
export function recordBindingIsRewritten(lowerer: Lowerer, decl: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(decl.name)) return true;
  const symbol = lowerer.checker.getSymbolAtLocation(decl.name);
  if (symbol === undefined) return true;
  return rewrittenBindingSymbols(lowerer, ts.getSourceFileOfNode(decl)).has(symbol);
}

/** Whether the function reads its own `this` (or `super`): in its parameter
 * defaults, its body, or in an expression a nested scope evaluates in this
 * function's scope (a computed member name, a heritage expression, a
 * decorator, including parameter decorators). Everything else in a nested
 * non-arrow function or class reads that scope's own receiver; a nested arrow
 * captures this function's `this`, so it counts. */
export function functionReadsOwnReceiver(node: ts.FunctionLikeDeclaration): boolean {
  let readsThis = false;
  // Expressions of a nested function or class that are evaluated in this
  // function's scope.
  const visitNestedScopeOuterExpressions = (scope: ts.Node): void => {
    const visitDecorators = (target: ts.Node): void => {
      const decorators = (target as { decorators?: { nodes: readonly ts.Node[] } }).decorators;
      for (const decorator of decorators?.nodes ?? [])
        visit((decorator as { expression: ts.Node }).expression);
    };
    if (ts.isClassLikeDeclaration(scope)) {
      for (const clause of scope.heritageClauses?.nodes ?? []) ts.forEachChild(clause, visit);
      visitDecorators(scope);
      for (const member of scope.members.nodes) {
        const name = (member as { name?: ts.Node }).name;
        if (name !== undefined && ts.isComputedPropertyName(name)) visit(name.expression);
        visitDecorators(member);
        const parameters = (member as { parameters?: { nodes: readonly ts.Node[] } }).parameters;
        for (const parameter of parameters?.nodes ?? []) visitDecorators(parameter);
      }
      return;
    }
    if (ts.isFunctionLike(scope)) {
      const name = (scope as { name?: ts.Node }).name;
      if (name !== undefined && ts.isComputedPropertyName(name)) visit(name.expression);
      visitDecorators(scope);
      const parameters = (scope as { parameters?: { nodes: readonly ts.Node[] } }).parameters;
      for (const parameter of parameters?.nodes ?? []) visitDecorators(parameter);
    }
  };
  const visit = (child: ts.Node): void => {
    if (readsThis) return;
    if (child.kind === ts.SyntaxKind.ThisKeyword || child.kind === ts.SyntaxKind.SuperKeyword) {
      readsThis = true;
      return;
    }
    if (child !== node && (ts.isFunctionLike(child) || ts.isClassLikeDeclaration(child))) {
      if (ts.isArrowFunction(child)) ts.forEachChild(child, visit);
      else visitNestedScopeOuterExpressions(child);
      return;
    }
    ts.forEachChild(child, visit);
  };
  for (const parameter of node.parameters.nodes) visit(parameter);
  if (node.body !== undefined) visit(node.body);
  return readsThis;
}
