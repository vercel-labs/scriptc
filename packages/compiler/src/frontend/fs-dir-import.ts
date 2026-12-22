/* Provenance of the @scriptc/fs-dir exports. The package is scriptc's own
 * (packages/fs-dir): a compiled program lowers its calls to the runtime's
 * descriptor-relative operations, and the package's JavaScript body never
 * runs. The module is internal to scriptc, not a public API. */
import * as ts from "./ts7/adapter.js";

export const FS_DIR_MODULE = "@scriptc/fs-dir";

export type FsDirMember = "openDirNoFollow" | "openChild" | "names" | "childKind";

function isFsDirMember(name: string): name is FsDirMember {
  return (
    name === "openDirNoFollow" || name === "openChild" || name === "names" || name === "childKind"
  );
}

function moduleSpecifierText(decl: ts.Node | undefined): string | null {
  return ts.isImportDeclaration(decl) && ts.isStringLiteral(decl.moduleSpecifier)
    ? decl.moduleSpecifier.text
    : null;
}

/** What an identifier binds from @scriptc/fs-dir: a named import of one of
 * its functions, the namespace import, or nothing. */
export function fsDirBindingOf(
  program: ts.Program,
  ident: ts.Identifier,
): FsDirMember | "namespace" | null {
  const symbol = program.getTypeChecker().getSymbolAtLocation(ident);
  const decl = symbol ? symbol.declarations[0] : undefined;
  if (decl === undefined) return null;
  if (ts.isNamespaceImport(decl))
    return moduleSpecifierText(decl.parent?.parent) === FS_DIR_MODULE ? "namespace" : null;
  if (!ts.isImportSpecifier(decl)) return null;
  if (moduleSpecifierText(decl.parent?.parent?.parent) !== FS_DIR_MODULE) return null;
  const member = decl.propertyName?.text ?? decl.name.text;
  return isFsDirMember(member) ? member : null;
}

/** The @scriptc/fs-dir export an identifier is a named-import binding of. */
export function fsDirImportOf(program: ts.Program, ident: ts.Identifier): FsDirMember | null {
  const binding = fsDirBindingOf(program, ident);
  return binding === "namespace" ? null : binding;
}

/** Whether an identifier is a namespace-import binding of @scriptc/fs-dir
 * (`import * as fsDir from "@scriptc/fs-dir"`). */
export function isFsDirNamespace(program: ts.Program, ident: ts.Identifier): boolean {
  return fsDirBindingOf(program, ident) === "namespace";
}

/** The @scriptc/fs-dir function a call's callee names: a named import (also
 * renamed) or a namespace member. */
export function fsDirCalleeOf(program: ts.Program, callee: ts.Expression): FsDirMember | null {
  if (ts.isIdentifier(callee)) return fsDirImportOf(program, callee);
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.questionDotToken ||
    !ts.isIdentifier(callee.name) ||
    !ts.isIdentifier(callee.expression)
  )
    return null;
  const member = callee.name.text;
  if (!isFsDirMember(member)) return null;
  return isFsDirNamespace(program, callee.expression) ? member : null;
}
