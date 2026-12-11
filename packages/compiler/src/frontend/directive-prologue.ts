/* A directive prologue's "use strict" applies to the function or script it
 * opens, and both places that decide strictness — the early-error pass and
 * the lowering's classification — have to answer it from the same text. */

import * as ts from "./ts7/adapter.js";

/** Whether a statement list opens with a "use strict" directive. A directive
 * is the literal as written, not the string it denotes: the directive
 * prologue's "use strict" is the source text, so an escape such as
 * `"\u0075se strict"` has the same StringValue and still leaves the code
 * sloppy (ECMA-262 §11.2.1). Reading the text costs a walk back over the
 * comments in front of the literal, so callers keep the answer per statement
 * list. */
export function opensWithUseStrict(statements: readonly ts.Statement[]): boolean {
  for (const stmt of statements) {
    if (!ts.isExpressionStatement(stmt)) return false;
    const expr = stmt.expression;
    if (!ts.isStringLiteral(expr)) return false;
    const raw = expr.getText();
    if (raw === '"use strict"' || raw === "'use strict'") return true;
  }
  return false;
}
