/* A member read on a module namespace object for a name the JavaScript
 * module does not provide.
 *
 * TypeScript resolves the member through the declaration beside the
 * JavaScript — a declaration that may re-export the name from the package
 * the module was copied out of. Node's namespace object has no such
 * property: the read is `undefined`. Only a static NAMED import of the
 * missing name is Node's link-time SyntaxError (program.ts's named-import
 * link check); a member read is not, and the checker names a value the
 * runtime does not have.
 *
 * The read lowers as a checked-dynamic undefined: `typeof`, equality and
 * truthiness answer Node's, and a use that requires the declared type goes
 * through the checked conversion (which fails at run time, where Node's own
 * use of the undefined value fails). */
import * as ts from "../ts7/adapter.js";
import type { IrExpr } from "../../ir/ir.js";
import { dynUndefinedExpr } from "../../ir/build.js";
import { projectDeclarationSiblingOf } from "../resolve.js";
import { jsRuntimeExportOf } from "../js-runtime-exports.js";
import { isCjsJsFile, locOf } from "../program.js";
import { tsgoPath } from "../dts-paths.js";
import type { Lowerer } from "./lowerer.js";

export function missingNamespaceMemberValue(
  lowerer: Lowerer,
  access: ts.PropertyAccessExpression,
): IrExpr | null {
  if (access.questionDotToken !== undefined || !ts.isIdentifier(access.name)) return null;
  const source = moduleNamespaceSourceOf(lowerer, access.expression);
  if (source === null || source.isDeclarationFile) return null;
  if (isCjsJsFile(source, lowerer.program)) return null;
  // Only a project JavaScript module has a declaration beside it that can
  // claim exports the runtime does not have; packages and TypeScript
  // modules keep their existing paths.
  if (projectDeclarationSiblingOf(tsgoPath(source.fileName)) === null) return null;
  const runtime = jsRuntimeExportOf(
    {
      checker: lowerer.checker,
      resolveImport: (from, specifier) => lowerer.facts.importedModule(from, specifier),
      isCjsModule: (module) => isCjsJsFile(module, lowerer.program),
    },
    source,
    access.name.text,
  );
  // Provided (or conflicting: the module's own link owns that failure).
  if (runtime !== null) return null;
  return dynUndefinedExpr(locOf(access));
}

/** The program module a receiver value is the namespace object of: a
 * namespace import binding, or a binding whose type names a module
 * namespace (a dynamic import's namespace). */
function moduleNamespaceSourceOf(lowerer: Lowerer, receiver: ts.Expression): ts.SourceFile | null {
  if (!ts.isIdentifier(receiver)) return null;
  const namespaceImport = lowerer.checker
    .getSymbolAtLocation(receiver)
    ?.declarations.find(ts.isNamespaceImport);
  if (namespaceImport !== undefined) {
    const stmt = namespaceImport.parent?.parent;
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) return null;
    return lowerer.facts.importedModule(
      ts.getSourceFileOfNode(namespaceImport),
      stmt.moduleSpecifier.text,
    );
  }
  const type = lowerer.mapTypeOf(lowerer.typeOf(receiver));
  return type?.kind === "moduleNs" ? lowerer.sourceFileOfModuleNamespace(type) : null;
}
