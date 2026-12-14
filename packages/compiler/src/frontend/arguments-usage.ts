import * as ts from "./ts7/adapter.js";

/** Whether an identifier in a function body reads the runtime arguments object. */
export function isArgumentsRead(id: ts.Identifier): boolean {
  const parent = id.parent;
  // A shorthand object property reads its value, but other `name` positions
  // declare a binding or spell a property (including `o.arguments`).
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if ((parent as ts.Node & { name?: ts.Node }).name === id) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === id) return false;
  if (ts.isLabeledStatement(parent) && parent.label === id) return false;
  if ((ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === id)
    return false;
  return true;
}

/** Walks the parts of one function's scope that can see that function's
 * `arguments`: the given roots in order, minus the scope a nested plain
 * function or method owns. A nested non-arrow function-like keeps only its
 * computed property name, which is evaluated where the function-like is
 * created rather than inside it. `read` answers true to end the walk. */
function walkArgumentsScope(roots: readonly ts.Node[], read: (node: ts.Node) => boolean): void {
  const pending = [...roots];
  // Iterative walking, with one explicit work list instead of recursion,
  // preserves the frontend's nesting fence on deep trees. A read cursor keeps
  // the list linear on wide literals, where shift() would be quadratic.
  for (let next = 0; next < pending.length; next++) {
    let stopped = false;
    ts.walkPreorder(pending[next]!, (node) => {
      if (read(node)) {
        stopped = true;
        return "stop";
      }
      if (ts.isTypeNode(node)) return "skip";
      if (ts.isFunctionLike(node) && !ts.isArrowFunction(node)) {
        const name = node.name;
        if (name !== undefined && ts.isComputedPropertyName(name)) pending.push(name);
        return "skip";
      }
      return undefined;
    });
    if (stopped) return;
  }
}

/** Does this function read its own `arguments`? That includes the parameter
 * default initializers, which run in the function's scope before its body, and
 * the computed property names of nested plain functions and methods, which are
 * evaluated in this function's scope. Nested plain functions and methods own
 * theirs; arrows inherit the enclosing one. */
export function bodyReadsArguments(fn: ts.Node): boolean {
  if (fn.body === undefined) return false;
  const parameters = fn.parameters?.nodes ?? [];
  let found = false;
  walkArgumentsScope([...parameters, fn.body], (node) => {
    if (ts.isIdentifier(node) && node.text === "arguments" && isArgumentsRead(node)) {
      found = true;
      return true;
    }
    return false;
  });
  return found;
}

/** Whether an expression is assigned, updated or deleted. */
export function isWritten(expr: ts.Node): boolean {
  let node = expr;
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  const parent = node.parent;
  if (ts.isBinaryExpression(parent))
    return (
      parent.left === node &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    );
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    return (
      parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken
    );
  if (ts.isForInStatement(parent) || ts.isForOfStatement(parent))
    return parent.initializer === node;
  if (
    ts.isArrayLiteralExpression(parent) ||
    ts.isSpreadElement(parent) ||
    ts.isShorthandPropertyAssignment(parent) ||
    (ts.isPropertyAssignment(parent) && parent.initializer === node)
  )
    return isWritten(parent);
  if (ts.isObjectLiteralExpression(parent) || ts.isSpreadAssignment(parent))
    return isWritten(parent);
  return ts.isDeleteExpression(parent);
}

/** Whether an identifier assigns its binding where it declares it: a
 * `var` with an initializer or in a for-in/for-of head, a destructured
 * element, or a function declaration's name. A redeclared parameter keeps
 * its binding, so each of these writes the parameter. */
function isDeclarationWrite(id: ts.Identifier): boolean {
  const parent = id.parent;
  if (ts.isVariableDeclaration(parent) && parent.name === id) {
    if (parent.initializer !== undefined) return true;
    const head = parent.parent?.parent;
    return (
      (ts.isForInStatement(head) || ts.isForOfStatement(head)) && head.initializer === parent.parent
    );
  }
  if (ts.isBindingElement(parent)) return parent.name === id;
  return ts.isFunctionDeclaration(parent) && parent.name === id;
}

/** Whether sloppy-mode `arguments` in `fn`'s own body behaves exactly like
 * an unmapped copy of the call's arguments. A mapped arguments object
 * aliases the named parameters, so it differs from a copy only when one
 * side is written after the other is read: reading `arguments.length`
 * never observes the aliasing, and element reads cannot observe it while
 * nothing writes an element or a parameter. The object itself must not
 * escape, since another holder could write through it. */
export function argumentsAliasingUnobservable(
  fn: ts.SignatureDeclaration,
  /** A use that only READS the object without letting another holder keep
   * it (Function.prototype.apply's argumentsList): the receiver cannot
   * write through it, so aliasing with the parameters stays unobservable. */
  isReadOnlyUse?: (id: ts.Identifier) => boolean,
): boolean {
  if (fn.body === undefined) return false;
  let elementReads = false;
  let escapes = false;
  walkArgumentsScope([fn.body], (node) => {
    if (!ts.isIdentifier(node) || node.text !== "arguments" || !isArgumentsRead(node)) return false;
    const parent = node.parent;
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === node &&
      parent.name.text === "length" &&
      !isWritten(parent)
    )
      return false;
    if (ts.isElementAccessExpression(parent) && parent.expression === node && !isWritten(parent)) {
      elementReads = true;
      return false;
    }
    if (isReadOnlyUse?.(node)) {
      // A forwarding use reads every element (apply walks the list), so it
      // counts like an indexed read: the parameter-write check below must
      // still run, because a mapped arguments object would carry a written
      // parameter's new value into the callee and the copy would not.
      elementReads = true;
      return false;
    }
    escapes = true;
    return true;
  });
  if (escapes) return false;
  if (!elementReads) return true;
  const names = new Set<string>();
  for (const p of fn.parameters.nodes) {
    if (!ts.isIdentifier(p.name)) return false;
    names.add(p.name.text);
  }
  // Any write to a parameter's name, including from nested closures and
  // shadowing bindings, conservatively counts as a parameter write.
  let paramWritten = false;
  ts.walkPreorder(fn.body, (node) => {
    if (ts.isTypeNode(node)) return "skip";
    if (
      ts.isIdentifier(node) &&
      names.has(node.text) &&
      (isWritten(node) || isDeclarationWrite(node))
    ) {
      paramWritten = true;
      return "stop";
    }
    return undefined;
  });
  return !paramWritten;
}
