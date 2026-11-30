import * as ts from "./ts7/syntax.js";
import { exportCallOf } from "./npm-static-rewrite-syntax.js";

/** A module whose whole export is an esbuild getter table:
 *
 *   var T = {};
 *   __export(T, { name: () => value, ... });
 *   module.exports = T;            // or module.exports = __toCommonJS(T);
 *
 * `__export` installs one enumerable getter per entry on T, so Node's
 * `require()` answers those names with the getter's return expression
 * evaluated per read, exactly like the plain member exports
 * (`exports.name = value`) the checker models. The checker sees only
 * `module.exports = <identifier>`, so every consumer of a require binding
 * that asks the checker for the member (the member symbol, the runtime
 * member census) needs this shape recognized from the syntax. */
export interface CjsGetterTable {
  /** The export names in table order (Node's own-key order after the
   * enumerable getters are defined), with the expression each getter
   * returns. The recognizer admits only the esbuild shape, where every
   * entry's getter is a zero-parameter function returning one expression,
   * so the value is never null. */
  entries: Map<string, ts.Expression>;
  /** The `module.exports = …` assignment that installs the table (the
   * KEPT one: Node keeps the last whole-export assignment). */
  install: ts.BinaryExpression;
  /** The identifier the table was defined on (`T` above). */
  target: string;
}

function unparen(expr: ts.Expression): ts.Expression {
  let e = expr;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  return e;
}

/** True for the `module.exports` property access. */
function isModuleExportsAccess(expr: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(expr) &&
    !expr.questionDotToken &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === "module" &&
    ts.isIdentifier(expr.name) &&
    expr.name.text === "exports"
  );
}

/** The getter-table target identifier an install value names: the
 * identifier itself, or esbuild's `__toCommonJS(T)` (helper counter
 * suffixes included). Null for every other value. */
function installTargetOf(rhs: ts.Expression): string | null {
  const e = unparen(rhs);
  if (ts.isIdentifier(e)) return e.text;
  if (
    ts.isCallExpression(e) &&
    ts.isIdentifier(e.expression) &&
    /^__toCommonJS\d*$/.test(e.expression.text) &&
    e.arguments.nodes.length === 1
  ) {
    const target = unparen(e.arguments.nodes[0]!);
    if (ts.isIdentifier(target)) return target.text;
  }
  return null;
}

/** The esbuild getter-table whole export of a JavaScript module, or null.
 * Pure syntax (no checker, no disk), so the program analysis and the
 * lowering share one answer. */
export function cjsGetterTableOf(sf: ts.SourceFile): CjsGetterTable | null {
  // Every esbuild getter table spells the helper: skip the statement walk
  // (and every ordinary CommonJS file) on the source bytes alone.
  if (!sf.text.includes("__export")) return null;
  // Node keeps the LAST whole-export assignment, so the table must be the
  // value it installs. `0 && (module.exports = { ... })` (the dead
  // annotation esbuild emits for Node's lexer) is not an assignment.
  let install: ts.BinaryExpression | null = null;
  for (const stmt of sf.statements.nodes) {
    if (!ts.isExpressionStatement(stmt)) continue;
    const e = stmt.expression;
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isModuleExportsAccess(e.left)
    )
      install = e;
  }
  if (install === null) return null;
  const target = installTargetOf(install.right);
  if (target === null) return null;
  const entries = new Map<string, ts.Expression>();
  let sawTable = false;
  for (const stmt of sf.statements.nodes) {
    if (!ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) continue;
    const table = exportCallOf(stmt.expression);
    if (table === null || table.target !== target) continue;
    // The esbuild shape: every entry a zero-parameter getter returning one
    // expression. Anything else is a different `__export` user, which the
    // ordinary (checker-visible) export paths own.
    if (table.entries.some(([, value]) => value === null)) return null;
    sawTable = true;
    for (const [name, value] of table.entries) entries.set(name, value!);
  }
  return sawTable ? { entries, install, target } : null;
}
