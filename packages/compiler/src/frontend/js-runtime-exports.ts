/* A JavaScript module's runtime export table, read from its own syntax.
 *
 * TypeScript resolves a project JavaScript file through the declaration
 * beside it: `deps/d13-slider.js` with `deps/d13-slider.d.ts` is ONE module
 * whose checker exports are the declaration's — a declaration that may
 * re-export a name from an npm package the runtime never loads. Node runs
 * the JavaScript, whose exports are the names its own `export` statements
 * provide, following its own import/re-export edges to the modules Node
 * loads. The two answers differ exactly where a copied dependency ships a
 * declaration beside it.
 *
 * This walk answers the RUNTIME side: the local declaration a JavaScript
 * module's `export` statement lands on, or that it provides no such name.
 * Re-export edges resolve through the program's own runtime resolution
 * (resolveImport), never the checker's declaration mapping, so a
 * declaration's value re-export can neither invent nor hide an export. */
import * as ts from "./ts7/adapter.js";

export interface RuntimeExportContext {
  readonly checker: ts.TypeChecker;
  /** The program module a specifier names when `from` imports it, by
   * Node's runtime resolution (program.ts's resolveImport). */
  resolveImport(from: ts.SourceFile, specifier: string): ts.SourceFile | null;
  /** Whether a module is CommonJS: its export table comes from Node's
   * lexer, not `export` syntax, so this walk cannot read it. */
  isCjsModule(module: ts.SourceFile): boolean;
}

/** A name a JavaScript module provides at runtime. `symbol` is the local
 * declaration the export lands on, when the syntax names one: a value the
 * compiled program can reference. It is null for an export whose value has
 * no single declaration (an anonymous `export default`), and for a
 * re-export into a module outside the program, whose own link answers for
 * the name. `conflict` marks Node's other answer: star exports that
 * disagree name the module as the failure, with its own message. */
export interface RuntimeExport {
  symbol: ts.Symbol | null;
  conflict?: boolean;
}

/** One walk's answers, keyed by module and export name, so a re-export graph
 * that reconverges through several star paths answers each module/name pair
 * once instead of once per path. `cycles` counts active-path truncations: an
 * answer that skipped a module already on the path read a partial graph, so
 * the frames it contributed to are not memoized. A frame that never truncated
 * answered the same query an empty path would, which is what its key names. */
interface ExportWalk {
  readonly memo: Map<string, { export: RuntimeExport | null }>;
  cycles: number;
}

/** The runtime export a JavaScript module provides under `name`, or null when
 * Node's linker would find no such export. */
export function jsRuntimeExportOf(
  ctx: RuntimeExportContext,
  module: ts.SourceFile,
  name: string,
): RuntimeExport | null {
  return findExport(ctx, module, name, new Set(), { memo: new Map(), cycles: 0 });
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) === true;
}

function isExported(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.ExportKeyword);
}

/** The imported module and imported name an import declaration binds `name`
 * to, or null when `name` is not an import binding of `module`. The walk is
 * syntactic: the checker would follow the declaration mapping. */
function importBindingOf(
  ctx: RuntimeExportContext,
  module: ts.SourceFile,
  name: string,
): { dep: ts.SourceFile; imported: string } | null {
  for (const stmt of module.statements.nodes) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const clause = stmt.importClause;
    if (clause === undefined || clause.phaseModifier === ts.SyntaxKind.TypeKeyword) continue;
    if (clause.name !== undefined && clause.name.text === name) {
      const dep = ctx.resolveImport(module, stmt.moduleSpecifier.text);
      return dep === null ? null : { dep, imported: "default" };
    }
    const bindings = clause.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements.nodes) {
      if (element.isTypeOnly || element.name.text !== name) continue;
      const dep = ctx.resolveImport(module, stmt.moduleSpecifier.text);
      return dep === null ? null : { dep, imported: (element.propertyName ?? element.name).text };
    }
  }
  return null;
}

/** The identifier `name` binds in a declaration name (`const { a: b } = x`
 * binds `b`), or null. */
function bindingNameNode(pattern: ts.BindingName, name: string): ts.Identifier | null {
  if (ts.isIdentifier(pattern)) return pattern.text === name ? pattern : null;
  if (!ts.isObjectBindingPattern(pattern) && !ts.isArrayBindingPattern(pattern)) return null;
  for (const element of pattern.elements.nodes) {
    if (!ts.isBindingElement(element) || element.name === undefined) continue;
    const found = bindingNameNode(element.name, name);
    if (found !== null) return found;
  }
  return null;
}

/** The export an `export { localName }` specifier names in its own module:
 * the local declaration, or the import binding it forwards. */
function localExportOf(
  ctx: RuntimeExportContext,
  module: ts.SourceFile,
  element: ts.ExportSpecifier,
  seen: ReadonlySet<string>,
  walk: ExportWalk,
): RuntimeExport | null {
  // `export { local as exported }`: the LOCAL name is the property name.
  const localName = (element.propertyName ?? element.name).text;
  const binding = importBindingOf(ctx, module, localName);
  if (binding !== null) return findExport(ctx, binding.dep, binding.imported, seen, walk);
  const local = ctx.checker.getSymbolAtLocation(element.propertyName ?? element.name);
  return local === undefined ? null : { symbol: local };
}

/** The export a module provides under `name` from its own statements (not
 * counting `export *`), or null. */
function ownExportOf(
  ctx: RuntimeExportContext,
  module: ts.SourceFile,
  name: string,
  seen: ReadonlySet<string>,
  walk: ExportWalk,
): RuntimeExport | null {
  for (const stmt of module.statements.nodes) {
    if (ts.isImportDeclaration(stmt)) continue;
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly) continue;
      const clause = stmt.exportClause;
      // `export * as ns from "./m"` exports the module namespace object
      // under `ns`; the namespace's own link answers its members.
      if (clause !== undefined && ts.isNamespaceExport(clause)) {
        if (clause.name.text === name) return { symbol: null };
        continue;
      }
      if (clause === undefined || !ts.isNamedExports(clause)) continue;
      for (const element of clause.elements.nodes) {
        if (element.isTypeOnly || element.name.text !== name) continue;
        const spec = stmt.moduleSpecifier;
        if (spec !== undefined && ts.isStringLiteral(spec)) {
          const dep = ctx.resolveImport(module, spec.text);
          // A re-export into a module this walk cannot read (a package's
          // declarations, a CommonJS module's lexer table) is provided as far
          // as this module's syntax goes: that target's own link answers for
          // the name.
          if (dep === null || dep.isDeclarationFile || ctx.isCjsModule(dep))
            return { symbol: null };
          const imported = (element.propertyName ?? element.name).text;
          return findExport(ctx, dep, imported, seen, walk);
        }
        return localExportOf(ctx, module, element, seen, walk);
      }
      continue;
    }
    if (ts.isExportAssignment(stmt)) {
      if (!stmt.isExportEquals && name === "default") return { symbol: null };
      continue;
    }
    if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) {
      const isDefault = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword);
      if (!isDefault && !isExported(stmt)) continue;
      const declared = stmt.name === undefined ? null : stmt.name.text;
      if (isDefault ? name !== "default" : declared !== name) continue;
      const nameNode = stmt.name;
      if (nameNode === undefined) return { symbol: null };
      return { symbol: ctx.checker.getSymbolAtLocation(nameNode) ?? null };
    }
    if (ts.isVariableStatement(stmt) && isExported(stmt)) {
      for (const decl of stmt.declarationList.declarations.nodes) {
        const bound = bindingNameNode(decl.name, name);
        if (bound === null) continue;
        return { symbol: ctx.checker.getSymbolAtLocation(bound) ?? null };
      }
    }
  }
  return null;
}

/** The export the module provides under `name`, following `export *` edges
 * for names no explicit export names. Two different star providers make the
 * name ambiguous, which the linker treats as not provided. */
function findExport(
  ctx: RuntimeExportContext,
  module: ts.SourceFile,
  name: string,
  seen: ReadonlySet<string>,
  walk: ExportWalk,
): RuntimeExport | null {
  if (module.isDeclarationFile) return { symbol: null };
  // A CommonJS module's export table comes from Node's lexer, which this
  // walk cannot read: count it as a possible provider (the star edge's
  // rule) rather than hiding a binding Node serves.
  if (ctx.isCjsModule(module)) return { symbol: null };
  const key = `${module.fileName}\0${name}`;
  if (seen.has(key)) {
    // The path closed on itself. This answer is partial, so the frames it
    // contributes to are the ones the memo must not keep.
    walk.cycles += 1;
    return null;
  }
  const memoized = walk.memo.get(key);
  if (memoized !== undefined) return memoized.export;
  const cyclesBefore = walk.cycles;
  const resolved = exportOfModule(ctx, module, name, new Set(seen).add(key), walk);
  // A frame no truncation reached answered the same query an empty path
  // answers, so a later path reads it instead of walking its stars again.
  if (walk.cycles === cyclesBefore) walk.memo.set(key, { export: resolved });
  return resolved;
}

/** The export `module` provides under `name`, given the path that reaches it:
 * its own statements, then the stars for a name none of them names. */
function exportOfModule(
  ctx: RuntimeExportContext,
  module: ts.SourceFile,
  name: string,
  seen: ReadonlySet<string>,
  walk: ExportWalk,
): RuntimeExport | null {
  const own = ownExportOf(ctx, module, name, seen, walk);
  if (own !== null) return own;
  if (name === "default") return null;
  let found: RuntimeExport | null = null;
  for (const stmt of module.statements.nodes) {
    if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly) continue;
    if (stmt.exportClause !== undefined) continue;
    const spec = stmt.moduleSpecifier;
    if (spec === undefined || !ts.isStringLiteral(spec)) continue;
    const dep = ctx.resolveImport(module, spec.text);
    if (dep === null || dep.fileName.endsWith(".json")) continue;
    // A star over CommonJS re-exports the names Node's lexer detects, which
    // this walk cannot read: count the module as a possible provider rather
    // than dropping a binding Node serves.
    if (ctx.isCjsModule(dep)) {
      if (found === null) found = { symbol: null };
      continue;
    }
    const candidate = findExport(ctx, dep, name, seen, walk);
    if (candidate === null) continue;
    // Two stars contribute the name: Node keeps it only when both paths end
    // at the SAME declaration; a name this walk cannot name (a re-export
    // into a module outside the program) cannot be shown equal to anything.
    if (found !== null && (candidate.symbol === null || found.symbol === null))
      return { symbol: null, conflict: true };
    if (found !== null && candidate.symbol !== found.symbol)
      return { symbol: null, conflict: true };
    if (candidate.conflict === true) return candidate;
    if (found === null) found = candidate;
  }
  return found;
}
