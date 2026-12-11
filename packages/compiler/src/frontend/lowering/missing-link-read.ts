/* A read of a binding Node's linker proved missing.
 *
 * Preflight's ESM named-import link check reports Node's "The requested
 * module '…' does not provide an export named '…'" as the program's
 * startup crash (program.ts, StartupCrash.missingExport): the error precedes
 * every module, so no reference to that binding ever evaluates. Node still
 * PARSED and linked every request up to it, so the rest of the program must
 * otherwise compile — a lowering refusal on the dead read would fail a
 * program Node rejects at start-up with a different message.
 *
 * The read therefore lowers as a checked-dynamic value: the dead code
 * type-checks in every position it uses it in (a call, a construction, a
 * member read, a typed slot), and no check it meets can fail. */
import * as ts from "../ts7/adapter.js";
import { DYN, type IrExpr } from "../../ir/ir.js";
import { nsUndefRead } from "./lower-namespaces.js";
import type { Lowerer } from "./lowerer.js";

/** The dead value of a reference to the missing export, or null for any
 * other expression. */
export function missingLinkRead(lowerer: Lowerer, expr: ts.Identifier): IrExpr | null {
  const missing = lowerer.startupCrash?.missingExport;
  if (missing === undefined) return null;
  const raw = lowerer.checker.getSymbolAtLocation(expr);
  if (!raw || (raw.flags & ts.SymbolFlags.Alias) === 0) return null;
  const imported = raw.declarations.find(
    (decl) => ts.isImportSpecifier(decl) || ts.isImportClause(decl),
  );
  if (imported === undefined) return null;
  const stmt = ts.isImportClause(imported) ? imported.parent : imported.parent?.parent?.parent;
  if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return null;
  const bound = ts.isImportClause(imported)
    ? "default"
    : (imported.propertyName ?? imported.name).text;
  if (bound !== missing.name) return null;
  const dep = lowerer.facts.importedModule(
    ts.getSourceFileOfNode(imported),
    stmt.moduleSpecifier.text,
  );
  const slash = (path: string): string => path.split("\\").join("/");
  if (dep === null || slash(dep.fileName) !== slash(missing.module)) return null;
  return nsUndefRead(lowerer, expr.text, expr, DYN);
}
