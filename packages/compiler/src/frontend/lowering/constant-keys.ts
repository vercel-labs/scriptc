/* String keys that are constant for every run of the program.
 *
 *   const KEY = "NODE_ENV";
 *   process.env[KEY] = "development";
 *
 * The bracket key reads a `const` binding whose initializer is a string
 * literal, so the name the write reaches is the one the build can read.
 * Analyses that decide what a computed key may reach (the `--define`
 * environment walk, constant-conditions.ts) and the checks that refuse a
 * change to a defined variable (refuseDefinedEnvWrite) treat such a key as
 * the literal it holds. A `let`, a parameter and a value that a call or a
 * computation produces stay computed. */
import * as ts from "../ts7/adapter.js";
import { withoutParenthesesAsSatisfiesNonNull } from "../outer-expressions.js";
import type { Lowerer } from "./lowerer.js";

/** The string `expr` holds in every run, or null when it is computed. */
export function constantStringKey(lowerer: Lowerer, expr: ts.Expression): string | null {
  return constantKey(lowerer, expr, new Set());
}

function constantKey(lowerer: Lowerer, expr: ts.Expression, seen: Set<ts.Node>): string | null {
  const e = withoutParenthesesAsSatisfiesNonNull(expr);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (!ts.isIdentifier(e)) return null;
  const declaration = lowerer.resolveValueSymbol(e)?.valueDeclaration;
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    !ts.isIdentifier(declaration.name) ||
    declaration.initializer === undefined
  )
    return null;
  const list = declaration.parent;
  if (
    list === undefined ||
    !ts.isVariableDeclarationList(list) ||
    (list.flags & ts.NodeFlags.Const) !== ts.NodeFlags.Const ||
    (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) !== 0 ||
    seen.has(declaration)
  )
    return null;
  seen.add(declaration);
  return constantKey(lowerer, declaration.initializer, seen);
}
