import * as ts from "../../ts7/adapter.js";
import type { Lowerer } from "../lowerer.js";
import { identifiersNamed } from "../identifier-uses.js";
import { isMatchSliceType } from "../expressions/property-access.js";

/** Passed to `execGroups`/`matchGroups` instead of a capture bit mask of 0:
 * no element of the result can be observed (only its nullness, truthiness
 * or `.index`), so the runtime may return an empty array carrying just the
 * index. Capture bits stay below 2^53. */
export const EXEC_RESULT_INDEX_ONLY_MASK = 2 ** 62;

/** How an `exec` result is read. `mask` marks the capture slots read.
 * `capturesUnread` means no slot is read at all, so the runtime may return
 * an empty array carrying just the index. `indexRead` means a `.index`
 * read is present; when captures are also read this needs the full
 * metadata-carrying result. */
export interface ExecResultMask {
  mask: number;
  capturesUnread: boolean;
  indexRead: boolean;
}

/** The captures an `exec` result is read through, as a bit mask (bit k for
 * capture k), when every use of its binding can observe at most the
 * result's nullness, truthiness, `index` or constant-index elements:
 * null tests (`m === null`, `m != null`, ...), truthiness tests (`if (m)`,
 * `!m`, `while (m)`, `m ? a : b`), `.index` reads and constant-index
 * element reads (`m[3]`, `m[3]!`). No other use can tell an unread
 * capture, or the result's `index`/`input` properties, from a missing one,
 * so the runtime leaves them out. A mask of 0 also lets the runtime skip
 * the result's elements entirely (they cannot be observed).
 *
 * The binding is either the initializer of a `const`/`let` declaration or
 * a target that only `exec` calls (and `null`) assign. Null when any use
 * has another shape or the binding is exported. */
export function execResultCaptureMask(
  lowerer: Lowerer,
  call: ts.CallExpression,
): ExecResultMask | null {
  const target = resultBinding(lowerer, call);
  if (target === null) return null;
  const { declaration, name, symbol } = target;
  // The call is assigned to the binding: that assignment EXPRESSION
  // evaluates to the same result, and a value position around it
  // (`x = m = exec`, `f(m = exec)`, `(m = exec)[1]`) exposes the captures
  // the mask would elide.
  if (target.assignment !== null && assignmentValueEscapes(target.assignment)) return null;
  const list = declaration.parent;
  if (!ts.isVariableDeclarationList(list)) return null;
  const isConst = (list.flags & ts.NodeFlags.Const) !== 0;
  const isLet = (list.flags & ts.NodeFlags.Let) !== 0;
  if (!isConst && !isLet) return null; /* `var`: hoisted writes are hard to bound */
  if (isConst && declaration.initializer !== call) return null; /* assigned later */
  if (declaration.type !== undefined) {
    const declared = lowerer.mapTypeOf(lowerer.typeOf(name));
    if (!declared || !isMatchSliceType(lowerer, declared)) return null;
  }
  const statement = list.parent;
  if (
    ts.isVariableStatement(statement) &&
    statement.modifiers?.nodes.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  )
    return null;
  const read = new Set<number>();
  let indexRead = false;
  for (const use of identifiersNamed(lowerer, ts.getSourceFileOfNode(declaration), name.text)) {
    if (use === name || use === declaration.name) continue;
    if (lowerer.resolveValueSymbol(use) !== symbol) continue;
    const ref = outerValue(use);
    const parent = ref.parent;
    // A write is safe when it stores null or an exec result: every write
    // then produces the same match-slice shape, and reads of the binding
    // are checked below. The assignment EXPRESSION's value is that same
    // result, though: when it is used (`x = m = exec`, `(m = exec)[1]`, an
    // argument), a reader of the value can observe the captures elided
    // here, so the result may not be elided.
    if (isAssignmentTo(ref)) {
      if (assignmentValueEscapes(ref.parent!)) return null;
      continue;
    }
    if (ts.isBinaryExpression(parent) && EQUALITY.has(parent.operatorToken.kind)) {
      const other = parent.left === ref ? parent.right : parent.left;
      if (other.kind === ts.SyntaxKind.NullKeyword) continue;
      return null;
    }
    if (
      ts.isPropertyAccessExpression(parent) &&
      parent.expression === ref &&
      parent.questionDotToken === undefined &&
      parent.name.text === "index" &&
      isValueRead(parent)
    ) {
      indexRead = true;
      continue;
    }
    if (
      ts.isElementAccessExpression(parent) &&
      parent.expression === ref &&
      parent.questionDotToken === undefined &&
      ts.isNumericLiteral(parent.argumentExpression) &&
      isValueRead(parent)
    ) {
      const index = Number(parent.argumentExpression.text);
      if (!Number.isInteger(index) || index < 0 || index >= 53) return null;
      read.add(index);
      continue;
    }
    if (isTruthinessUse(ref)) continue;
    return null;
  }
  let mask = 0;
  for (const index of read) mask += 2 ** index;
  return { mask, capturesUnread: read.size === 0, indexRead };
}

/** The declaration of the binding the exec result is stored in: the call
 * itself initializes it, or assigns it to a `let` that only exec calls and
 * null write. Null for any other shape. */
function resultBinding(
  lowerer: Lowerer,
  call: ts.CallExpression,
): {
  declaration: ts.VariableDeclaration;
  name: ts.Identifier;
  symbol: ts.Symbol;
  /** The `m = exec(...)` assignment the call is the right side of, when
   * that is how the result reaches the binding. */
  assignment: ts.BinaryExpression | null;
} | null {
  let value: ts.Node = call;
  while (value.parent !== undefined && ts.isParenthesizedExpression(value.parent))
    value = value.parent;
  const parent = value.parent;
  if (
    ts.isVariableDeclaration(parent) &&
    parent.initializer === value &&
    ts.isIdentifier(parent.name)
  ) {
    const symbol = lowerer.resolveValueSymbol(parent.name);
    return symbol ? { declaration: parent, name: parent.name, symbol, assignment: null } : null;
  }
  if (
    !ts.isBinaryExpression(parent) ||
    parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
    parent.right !== value ||
    !ts.isIdentifier(parent.left)
  )
    return null;
  const symbol = lowerer.resolveValueSymbol(parent.left);
  if (!symbol || !symbol.valueDeclaration || !ts.isVariableDeclaration(symbol.valueDeclaration))
    return null;
  return { declaration: symbol.valueDeclaration, name: parent.left, symbol, assignment: parent };
}

/** Whether `ref` is the target of a plain `=` whose value is null or an
 * exec call: the only writes a mask-elided binding may receive besides
 * its initialization. */
function isAssignmentTo(ref: ts.Node): boolean {
  const parent = ref.parent;
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === ref &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    isNullOrExecCall(parent.right)
  );
}

/** Whether the value of `assignment` (the left side of `m = exec(...)`/
 * `m = null`) can be read by the program. The write itself does not escape,
 * but the assignment evaluates to the result, so a value position
 * (`x = m = exec`, `f(m = exec)`, `(m = exec)[1]`) exposes it. Only a
 * discarded value — an expression statement, a `for` initializer/update, a
 * non-final comma operand, `void` — may be elided. */
function assignmentValueEscapes(assignment: ts.Node): boolean {
  let value: ts.Node = assignment;
  for (;;) {
    const parent = value.parent;
    if (parent === undefined) return true;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isTypeAssertion(parent) ||
      ts.isSatisfiesExpression(parent)
    ) {
      value = parent;
      continue;
    }
    if (ts.isExpressionStatement(parent)) return false;
    if (ts.isForStatement(parent) && (parent.initializer === value || parent.incrementor === value))
      return false;
    if (ts.isVoidExpression(parent) && parent.expression === value) return false;
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.CommaToken &&
      parent.left === value
    )
      return false;
    return true;
  }
}

function isNullOrExecCall(node: ts.Node): boolean {
  let value = node;
  while (value.parent !== undefined && ts.isParenthesizedExpression(value)) value = value.parent;
  if (value.kind === ts.SyntaxKind.NullKeyword) return true;
  return (
    ts.isCallExpression(value) &&
    ts.isPropertyAccessExpression(value.expression) &&
    value.expression.questionDotToken === undefined &&
    value.expression.name.text === "exec"
  );
}

const EQUALITY = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

/** A use that only asks whether the value is truthy or nullish, and never
 * lets the value itself escape: a condition, `!m`, or `m ? a : b`. */
function isTruthinessUse(ref: ts.Node): boolean {
  const parent = ref.parent;
  if (
    ts.isIfStatement(parent) ||
    ts.isWhileStatement(parent) ||
    ts.isDoStatement(parent) ||
    ts.isForStatement(parent)
  )
    return parent.expression === ref;
  if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken)
    return parent.operand === ref;
  return ts.isConditionalExpression(parent) && parent.condition === ref;
}

function outerValue(node: ts.Node): ts.Node {
  let ref = node;
  while (ts.isParenthesizedExpression(ref.parent) || ts.isNonNullExpression(ref.parent))
    ref = ref.parent;
  return ref;
}

/** An element read whose value is only consumed: not a write, update,
 * delete or destructuring target. */
function isValueRead(access: ts.Node): boolean {
  const ref = outerValue(access);
  const parent = ref.parent;
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === ref &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  )
    return false;
  return !(
    (ts.isPrefixUnaryExpression(parent) &&
      (parent.operator === ts.SyntaxKind.PlusPlusToken ||
        parent.operator === ts.SyntaxKind.MinusMinusToken)) ||
    ts.isPostfixUnaryExpression(parent) ||
    ts.isDeleteExpression(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isObjectLiteralElementLike(parent) ||
    ts.isSpreadElement(parent) ||
    ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === ref)
  );
}
