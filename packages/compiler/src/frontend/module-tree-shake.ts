/* Module-level tree shaking for installed packages.
 *
 * Node evaluates every module its import graph reaches, so the compiled graph
 * normally keeps every package module a barrel re-exports, including modules
 * the program never reads a binding from. Those modules still have to
 * compile, and a module the program never uses can carry a construct the
 * native build has no lowering for and refuse the whole package for it.
 *
 * This pass answers the narrower question a build needs: which package
 * modules can be left out of the COMPILED order without changing what the
 * program observes. A module is left out when it is not live (no live module
 * reads one of its exports) and its top level is side-effect free, so not
 * evaluating it is indistinguishable from evaluating it, a side-effect import
 * of it included.
 *
 * Liveness is deliberately conservative. It understands named imports and
 * named re-exports through a barrel; a namespace or default import, an
 * `export *`, or a `require()` marks the target live with every name, so a
 * module this pass does not understand is never dropped. A module only a
 * dynamic `import()` reaches is not in the order this pass sees; lowering
 * adds such modules after it, so they are never candidates. The pass only
 * ever removes modules from the order; it adds none and never changes an
 * order it keeps. */

import * as ts from "./ts7/adapter.js";
import type { CycleEdge } from "./program.js";

/** The modules of `order` that the program cannot observe. */
export function droppedPackageModules(
  entry: ts.SourceFile,
  order: readonly ts.SourceFile[],
  edges: ReadonlyMap<ts.SourceFile, readonly CycleEdge[]>,
): Set<ts.SourceFile> {
  const infos = new Map<ts.SourceFile, ModuleInfo>();
  for (const sf of order) infos.set(sf, moduleInfo(sf, edges.get(sf) ?? []));
  // Evaluating a module runs the top levels of everything it statically
  // imports, so an effect anywhere in that closure is an effect of
  // evaluating the module. Dropping a module whose closure can do something
  // would skip that work; a target outside the analyzed order counts as
  // effectful.
  const effectful = new Set<ts.SourceFile>();
  const geo = (sf: ts.SourceFile): boolean => {
    const info = infos.get(sf);
    return info === undefined ? true : effectful.has(sf);
  };
  const eager = (sf: ts.SourceFile): boolean => {
    const info = infos.get(sf);
    return info === undefined ? true : !info.pureTopLevel;
  };
  for (const [sf, info] of infos) if (!info.pureTopLevel) effectful.add(sf);
  for (;;) {
    let grew = false;
    for (const [sf, info] of infos) {
      if (effectful.has(sf) || eager(sf)) continue;
      if (info.targets.some((target) => geo(target) || eager(target))) {
        effectful.add(sf);
        grew = true;
      }
    }
    if (!grew) break;
  }

  const live = new Set<ts.SourceFile>();
  const used = new Map<ts.SourceFile, Set<string> | "all">();
  const queue: ts.SourceFile[] = [];

  // A module is requeued whenever the set of names read from it grows, even
  // when it is already live: a barrel processed for one export has not yet
  // followed another export that a later-live module reads, so the module
  // supplying that export would otherwise never be marked.
  const markAll = (sf: ts.SourceFile): void => {
    if (used.get(sf) === "all") return;
    used.set(sf, "all");
    live.add(sf);
    queue.push(sf);
  };
  const markNames = (sf: ts.SourceFile, names: readonly string[]): void => {
    const current = used.get(sf);
    if (current === "all") return;
    const set = current ?? new Set<string>();
    let grew = false;
    for (const name of names) {
      if (!set.has(name)) {
        set.add(name);
        grew = true;
      }
    }
    if (current === undefined) used.set(sf, set);
    if (grew || !live.has(sf)) {
      live.add(sf);
      queue.push(sf);
    }
  };

  // Program code (everything outside an installed package) and the entry are
  // roots: every binding they import is read by code this pass does not
  // analyze deeper.
  for (const sf of order) {
    const info = infos.get(sf);
    if (info === undefined || info.package === null || sf === entry) {
      live.add(sf);
      queue.push(sf);
      markImports(info, markAll, markNames);
    }
  }

  // A live module evaluates everything it statically imports, even a module
  // whose exports it never reads. An impure target must therefore be kept,
  // and its own imports with it. Iterate until no target is newly kept; a
  // module imported only by dropped modules is never reached here, so an
  // impure module the program cannot reach is dropped with its importer.
  for (;;) {
    while (queue.length > 0) {
      const sf = queue.shift()!;
      const info = infos.get(sf);
      if (info === undefined) continue;
      const names = used.get(sf) ?? "all";
      if (names !== "all") {
        // Follow every used name to where the module gets it. A barrel's code
        // does nothing else; a module with code of its own may also read any of
        // its imports, which the markImports below keeps.
        for (const name of names) {
          const source = info.exports.get(name);
          if (source === undefined || source.kind === "local") {
            markImports(info, markAll, markNames);
            break;
          }
          markNames(source.target, [source.name]);
        }
      }
      if (names === "all" || !info.barrel) markImports(info, markAll, markNames);
    }

    let grew = false;
    for (const sf of live) {
      const info = infos.get(sf);
      if (info === undefined) continue;
      for (const target of info.targets) {
        if (live.has(target) || used.get(target) === "all") continue;
        if (!effectful.has(target) && !eager(target)) continue;
        markAll(target);
        grew = true;
      }
    }
    if (!grew) break;
  }

  const dropped = new Set<ts.SourceFile>();
  for (const sf of order) {
    const info = infos.get(sf);
    if (info === undefined || info.package === null) continue;
    if (live.has(sf)) continue;
    if (effectful.has(sf) || eager(sf)) continue;
    dropped.add(sf);
  }
  // SCRIPTC_TREESHAKE_TRACE=1 prints every package module's verdict and why,
  // in order, the way SCRIPTC_INITIALIZERS_TRACE prints initializer verdicts.
  if (process.env["SCRIPTC_TREESHAKE_TRACE"] === "1") {
    for (const sf of order) {
      const info = infos.get(sf);
      if (info === undefined || info.package === null) continue;
      const state = dropped.has(sf) ? "drop" : "keep";
      const why = live.has(sf) ? "live" : effectful.has(sf) ? "effectful" : "unused";
      process.stderr.write(`[tree-shake] ${state} ${why} ${sf.fileName}\n`);
    }
  }
  return dropped;
}

interface ExportSource {
  kind: "local" | "any";
  target: ts.SourceFile;
  name: string;
}

interface ModuleInfo {
  /** The installed package directory this file belongs to, or null for
   * program code. */
  package: string | null;
  /** The module only re-exports other modules' bindings (no code of its
   * own), so liveness may follow a single exported name. */
  barrel: boolean;
  /** Every exported name, and where it comes from. */
  exports: Map<string, ExportSource | { kind: "local" }>;
  /** Named imports, by target module, with the imported name. */
  named: { target: ts.SourceFile; name: string }[];
  /** Imports that read anything the target exports (namespace, default,
   * side-effect, `export *`). */
  all: ts.SourceFile[];
  /** Every statically imported or re-exported module: evaluated whenever
   * this module is. */
  targets: ts.SourceFile[];
  /** The top level has no statement that could be observed. */
  pureTopLevel: boolean;
}

function markImports(
  info: ModuleInfo | undefined,
  markAll: (sf: ts.SourceFile) => void,
  markNames: (sf: ts.SourceFile, names: readonly string[]) => void,
): void {
  if (info === undefined) return;
  for (const target of info.all) markAll(target);
  for (const { target, name } of info.named) markNames(target, [name]);
}

function packageDirOf(file: string): string | null {
  const normalized = file.split("\\").join("/");
  const at = normalized.lastIndexOf("/node_modules/");
  if (at < 0) return null;
  const rest = normalized.slice(at + "/node_modules/".length);
  const parts = rest.split("/");
  const name = parts[0]?.startsWith("@") ? `${parts[0]}/${parts[1] ?? ""}` : (parts[0] ?? "");
  if (name === "") return null;
  return `${normalized.slice(0, at)}/node_modules/${name}`;
}

/** The module's import and export shape. */
function moduleInfo(sf: ts.SourceFile, edges: readonly CycleEdge[]): ModuleInfo {
  const byStmt = new Map<ts.Node, ts.SourceFile>();
  for (const edge of edges) if (edge.stmt !== undefined) byStmt.set(edge.stmt, edge.dep);
  const info: ModuleInfo = {
    package: packageDirOf(sf.fileName),
    barrel: true,
    exports: new Map(),
    named: [],
    all: [],
    targets: [],
    pureTopLevel: true,
  };
  // Local name of every imported binding, so a later `export { name }` (the
  // barrel spelling) follows the binding back to its module.
  const imported = new Map<string, { target: ts.SourceFile; name: string }>();
  // A require() edge names no binding: a live module's call loads the whole
  // target.
  for (const edge of edges) if (edge.stmt === undefined) info.all.push(edge.dep);
  let sawExport = false;
  // Names the module declares itself, for purity of self-mutations
  // (`bind.placeholder = …`) and for telling a builtin call from a shadowed
  // one.
  const localNames = new Set<string>();
  for (const stmt of sf.statements.nodes) {
    if (ts.isImportDeclaration(stmt)) {
      const dep = byStmt.get(stmt);
      if (dep === undefined) {
        info.pureTopLevel = false;
        continue;
      }
      info.targets.push(dep);
      const clause = stmt.importClause;
      if (clause === undefined) {
        // A side-effect import provides no name; the target is evaluated
        // unless it is pure and nothing else reads it.
        continue;
      }
      if (clause.name !== undefined) {
        info.all.push(dep);
        info.barrel = false;
        // An imported name shadows a global of the same spelling: `import
        // { Object } from "x"` is the package's binding, not the builtin.
        localNames.add(clause.name.text);
      }
      const bindings = clause.namedBindings;
      if (bindings === undefined) {
        // `import {} from` binds nothing.
      } else if (ts.isNamespaceImport(bindings)) {
        info.all.push(dep);
        info.barrel = false;
        localNames.add(bindings.name.text);
      } else {
        for (const element of bindings.elements.nodes) {
          const name = (element.propertyName ?? element.name).text;
          info.named.push({ target: dep, name });
          imported.set(element.name.text, { target: dep, name });
          localNames.add(element.name.text);
        }
      }
      continue;
    }
    if (ts.isExportDeclaration(stmt)) continue;
    if (ts.isVariableStatement(stmt)) {
      info.barrel = false;
      const exported = hasExport(stmt);
      for (const decl of stmt.declarationList.declarations.nodes) {
        if (decl.name !== undefined) {
          for (const name of bindingNames(decl.name)) localNames.add(name);
        }
        if (exported && ts.isIdentifier(decl.name)) {
          info.exports.set(decl.name.text, { kind: "local" });
        }
      }
      continue;
    }
    if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) {
      info.barrel = false;
      const name = stmt.name?.text;
      if (name !== undefined) localNames.add(name);
      markDeclarationExports(stmt, info);
      continue;
    }
    info.barrel = false;
  }
  // Purity: the statements whose evaluation a live module could observe.
  // Paths whose VALUE this module creates fresh (an object/array literal, a
  // function or class declaration, a literal, or an alias of one of those) are
  // tracked in program order: a write can replace a fresh value with one
  // another module holds, and a write through the path afterwards is then an
  // effect on that shared value.
  const ownedPaths = new Set<string>();
  const ownedRoots = new Set<string>();
  const inertRoots = new Set<string>();
  for (const stmt of sf.statements.nodes) {
    if (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) continue;
    if (ts.isFunctionDeclaration(stmt)) {
      const name = stmt.name?.text;
      if (name !== undefined) {
        ownedRoots.add(name);
        ownedPaths.add(name);
        inertRoots.add(name);
      }
      continue;
    }
    if (ts.isClassDeclaration(stmt)) {
      const name = stmt.name?.text;
      if (name !== undefined) {
        ownedRoots.add(name);
        ownedPaths.add(name);
      }
      if (!pureClass(stmt, localNames, ownedPaths, inertRoots)) info.pureTopLevel = false;
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations.nodes) {
        if (
          decl.initializer !== undefined &&
          !isPureExpression(decl.initializer, localNames, ownedPaths, inertRoots)
        ) {
          info.pureTopLevel = false;
        }
        // A destructuring pattern reads members or iterates, which can run
        // user code; only a value the module built or a literal is inert.
        if (
          decl.initializer !== undefined &&
          decl.name !== undefined &&
          !ts.isIdentifier(decl.name) &&
          !isInertValue(decl.initializer, localNames, ownedPaths, inertRoots)
        ) {
          info.pureTopLevel = false;
        }
        if (
          decl.initializer !== undefined &&
          decl.name !== undefined &&
          ts.isIdentifier(decl.name)
        ) {
          const created = ownedValuePaths(decl.name.text, decl.initializer, ownedRoots, inertRoots);
          if (created !== null) {
            ownedRoots.add(decl.name.text);
            if (created.inert) inertRoots.add(decl.name.text);
            for (const path of created.paths) ownedPaths.add(path);
          }
        }
      }
      continue;
    }
    if (ts.isExpressionStatement(stmt)) {
      if (ts.isStringLiteral(stmt.expression)) continue;
      if (isLocalMutation(stmt.expression, localNames, ownedPaths, inertRoots)) {
        invalidateAfterWrite(stmt.expression, ownedRoots, ownedPaths, inertRoots);
        continue;
      }
      info.pureTopLevel = false;
      continue;
    }
    info.pureTopLevel = false;
  }
  for (const stmt of sf.statements.nodes) {
    if (!ts.isExportDeclaration(stmt)) continue;
    sawExport = true;
    const dep = stmt.moduleSpecifier === undefined ? undefined : byStmt.get(stmt);
    if (dep !== undefined) info.targets.push(dep);
    if (stmt.exportClause === undefined) {
      // `export * from "./m"`: any name may come from there.
      if (dep !== undefined) info.all.push(dep);
      else info.barrel = false;
      continue;
    }
    if (ts.isNamespaceExport(stmt.exportClause)) {
      if (dep !== undefined) info.all.push(dep);
      else info.barrel = false;
      continue;
    }
    for (const element of stmt.exportClause.elements.nodes) {
      const exportedName = element.name.text;
      if (dep !== undefined) {
        const importedName = element.propertyName?.text ?? exportedName;
        info.exports.set(exportedName, { kind: "any", target: dep, name: importedName });
        continue;
      }
      const localName = (element.propertyName ?? element.name).text;
      const source = imported.get(localName);
      if (source === undefined) info.exports.set(exportedName, { kind: "local" });
      else
        info.exports.set(exportedName, { kind: "any", target: source.target, name: source.name });
    }
  }
  void sawExport;
  return info;
}

function markDeclarationExports(node: ts.Node, info: ModuleInfo): void {
  if (!hasExport(node)) return;
  const name = (node as ts.Node & { name?: ts.Identifier }).name;
  if (name === undefined) return;
  info.exports.set(name.text, { kind: "local" });
}

function hasExport(node: ts.Node): boolean {
  return ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true;
}

const EMPTY_LOCALS: ReadonlySet<string> = new Set();
const EMPTY_OWNED: ReadonlySet<string> = new Set();
const PURE_CALLEES: ReadonlySet<string> = new Set([
  "RegExp",
  "Symbol",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Object",
  "Array",
  "String",
  "Number",
  "Boolean",
  "BigInt",
]);

function bindingNames(name: ts.Node): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const out: string[] = [];
  if (ts.isArrayBindingPattern(name) || ts.isObjectBindingPattern(name)) {
    for (const element of name.elements.nodes) {
      if (ts.isOmittedExpression(element)) continue;
      if (element.name !== undefined) out.push(...bindingNames(element.name));
    }
  }
  return out;
}

/** A class statement is pure when its members do no work at definition:
 * only static initializers are evaluated then, so they must be pure, and a
 * static block is never pure. */
function pureClass(
  decl: ts.ClassDeclaration,
  locals: ReadonlySet<string>,
  owned: ReadonlySet<string>,
  inert: ReadonlySet<string>,
): boolean {
  // A heritage clause evaluates the base expression at the class statement;
  // decorators run there too, and a computed member name evaluates its
  // expression. Unknown work at definition keeps the module.
  if (decl.heritageClauses !== undefined && decl.heritageClauses.nodes.length > 0) return false;
  const classDecorators = (decl as { modifiers?: { nodes: readonly ts.Node[] } }).modifiers?.nodes;
  if (classDecorators?.some((m) => m.kind === ts.SyntaxKind.Decorator)) return false;
  const decoratorsOf = (node: ts.Node): readonly ts.Node[] =>
    (node as { modifiers?: { nodes: readonly ts.Node[] } }).modifiers?.nodes ?? [];
  for (const member of decl.members.nodes) {
    if (member.kind === ts.SyntaxKind.ClassStaticBlockDeclaration) return false;
    if (decoratorsOf(member).some((m) => m.kind === ts.SyntaxKind.Decorator)) return false;
    const name = (member as { name?: ts.Node }).name;
    if (name !== undefined && ts.isComputedPropertyName(name)) {
      if (!isPureExpression(name.expression, locals, owned, inert)) return false;
    }
    const isStatic =
      ts.getModifiers(member)?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword) === true;
    if (!isStatic) continue;
    if (ts.isPropertyDeclaration(member) && member.initializer !== undefined) {
      if (!isPureExpression(member.initializer, locals, owned, inert)) return false;
    }
  }
  return true;
}

/** A property path rooted at a binding the module declares itself
 * (`toolkit.partial.placeholder`): writing through it changes only that
 * value. */
/** The dotted path an expression names from a binding (`toolkit.partial[0].x`),
 * when every step is a plain member read with a literal key. Null for anything
 * else (a call, a computed index, `this`, a literal receiver). */
function pathOf(expr: ts.Expression): string | null {
  const names: string[] = [];
  let node: ts.Expression = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) {
      node = node.expression;
      continue;
    }
    if (ts.isPropertyAccessExpression(node)) {
      names.unshift(node.name.text);
      node = node.expression;
      continue;
    }
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      if (
        ts.isStringLiteral(key) ||
        ts.isNumericLiteral(key) ||
        ts.isNoSubstitutionTemplateLiteral(key)
      ) {
        names.unshift(key.text);
        node = node.expression;
        continue;
      }
      return null;
    }
    break;
  }
  if (!ts.isIdentifier(node)) return null;
  names.unshift(node.text);
  return names.join(".");
}

/** The paths whose VALUE this module creates: the binding itself for a fresh
 * literal, function or class, and the literal-valued member paths inside it.
 * A shorthand member (`{ shared }`) counts only when `shared` is itself a value
 * this module created; anything else (an import, a call result) leaves that
 * path non-owned, so a later write or read through it is an effect. */
interface OwnedValue {
  paths: string[];
  /** Reading the value runs no user code: its own members are data, and a
   * value it was copied from was read when the module built it. */
  inert: boolean;
}

function ownedValuePaths(
  path: string,
  expr: ts.Expression,
  ownedRoots: ReadonlySet<string>,
  inertRoots: ReadonlySet<string>,
): OwnedValue | null {
  let node = expr;
  for (;;) {
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isTypeAssertion(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      node = node.expression;
      continue;
    }
    break;
  }
  if (ts.isIdentifier(node))
    return ownedRoots.has(node.text) ? { paths: [path], inert: inertRoots.has(node.text) } : null;
  if (ts.isObjectLiteralExpression(node)) {
    const out = [path];
    let inert = true;
    for (const member of node.properties.nodes) {
      // An accessor makes a read of the member run code.
      if (
        ts.isGetAccessorDeclaration(member) ||
        ts.isSetAccessorDeclaration(member) ||
        ts.isMethodDeclaration(member)
      ) {
        inert = false;
        continue;
      }
      if (ts.isPropertyAssignment(member)) {
        const name = member.name;
        const key =
          ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)
            ? name.text
            : null;
        if (key === null || member.initializer === undefined) continue;
        const inner = ownedValuePaths(`${path}.${key}`, member.initializer, ownedRoots, inertRoots);
        if (inner !== null) out.push(...inner.paths);
        continue;
      }
      const shorthand = ts.isShorthandPropertyAssignment(member) ? member.name?.text : undefined;
      if (shorthand !== undefined && ownedRoots.has(shorthand)) {
        out.push(`${path}.${shorthand}`);
      }
    }
    return { paths: out, inert };
  }
  // An array's elements are reachable only by index, so just the array itself
  // is owned; an element step stays non-owned.
  if (ts.isArrayLiteralExpression(node)) return { paths: [path], inert: true };
  if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    return { paths: [path], inert: true };
  }
  // A class expression runs its heritage and static blocks where it appears,
  // so the value it makes is not a plain data value.
  if (ts.isClassExpression(node)) return { paths: [path], inert: false };
  if (
    ts.isStringLiteral(node) ||
    ts.isNumericLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isBigIntLiteral(node) ||
    ts.isRegularExpressionLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  )
    return { paths: [path], inert: true };
  return null;
}

/** A property path the module built itself (`toolkit.partial.placeholder`):
 * writing through it changes only that value. */
function isPathOnLocal(expr: ts.Expression, owned: ReadonlySet<string>): boolean {
  const path = pathOf(expr);
  return path !== null && owned.has(path);
}

/** Forget a path and everything under it: the value there may now be one
 * another module holds. */
function dropOwnedPath(
  path: string,
  roots: Set<string>,
  paths: Set<string>,
  inert: Set<string>,
): void {
  paths.delete(path);
  const prefix = `${path}.`;
  for (const entry of [...paths]) if (entry.startsWith(prefix)) paths.delete(entry);
  if (!path.includes(".")) {
    roots.delete(path);
    inert.delete(path);
  }
}

/** A write through a path the module built can rebind what that path and the
 * paths under it refer to: `state.child = shared` leaves `state.child` an
 * alias of another module's object, so ownership of it is dropped unless the
 * write stores a value this module creates itself. */
function invalidateAfterWrite(
  expr: ts.Expression,
  roots: Set<string>,
  paths: Set<string>,
  inert: Set<string>,
): void {
  if (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.expression.text === "Object" &&
    expr.expression.name.text === "assign"
  ) {
    const target = expr.arguments.nodes[0];
    const path = target === undefined ? null : pathOf(target);
    if (path === null) return;
    // Every member the target had may now be a source's value: the target
    // object stays the module's own, its members do not.
    const prefix = `${path}.`;
    for (const entry of [...paths]) if (entry.startsWith(prefix)) paths.delete(entry);
    return;
  }
  if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
  const path = pathOf(expr.left);
  if (path === null) return;
  dropOwnedPath(path, roots, paths, inert);
  const created = ownedValuePaths(path, expr.right, roots, inert);
  if (created === null) return;
  if (!path.includes(".")) {
    roots.add(path);
    if (created.inert) inert.add(path);
  }
  for (const entry of created.paths) paths.add(entry);
}

/** `bind.placeholder = …`, `memoize.Cache = Map`: a write to a property of a
 * value the module creates itself cannot be observed by a module that never
 * reads this one. */
function isLocalMutation(
  expr: ts.Expression,
  locals: ReadonlySet<string>,
  owned: ReadonlySet<string>,
  inert: ReadonlySet<string>,
): boolean {
  // `Object.assign(local, ...)`: the target is a value only this module
  // holds, so the copy cannot be observed by a module that never reads it.
  if (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.expression.text === "Object" &&
    expr.expression.name.text === "assign" &&
    !locals.has("Object")
  ) {
    const args = expr.arguments.nodes;
    const target = args[0];
    if (target === undefined || !isPathOnLocal(target, owned)) return false;
    // Copying a source reads its own enumerable properties, so a source with
    // a getter (or one that may hold an accessor) runs code.
    return args
      .slice(1)
      .every(
        (argument) =>
          isPureExpression(argument, locals, owned, inert) &&
          isInertValue(argument, locals, owned, inert),
      );
  }
  if (!ts.isBinaryExpression(expr) || expr.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
    return false;
  return isPathOnLocal(expr.left, owned) && isPureExpression(expr.right, locals, owned, inert);
}

/** A top-level initializer whose evaluation the program cannot observe when
 * nothing reads the binding: literals and constructors of literals. A call or
 * an assignment may do anything and keeps the module. */
/** The bundler PURE annotation in a call's leading trivia. */
function hasPureAnnotation(node: ts.Node): boolean {
  const sf = ts.getSourceFileOfNode(node);
  const trivia = sf.text.slice(node.pos, ts.tokenStartOfNode(node));
  return trivia.includes("@__PURE__") || trivia.includes("#__PURE__");
}

const CONVERSION_CALLEES: ReadonlySet<string> = new Set(["String", "Number", "BigInt"]);

/** Operators whose evaluation runs ToPrimitive/ToNumber on their operands. */
const COERCING_BINARY: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
]);

const COERCING_UNARY: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.TildeToken,
]);

function isPureExpression(
  node: ts.Expression,
  locals: ReadonlySet<string> = EMPTY_LOCALS,
  owned: ReadonlySet<string> = EMPTY_OWNED,
  inert: ReadonlySet<string> = EMPTY_OWNED,
): boolean {
  // A member the checker's syntax leaves without an initializer answers
  // here: unknown work, so not pure.
  if (node === undefined) return false;
  // A wrapper runs its operand: `(f())`, `void f()`, `typeof f()` (the
  // operand of typeof IS evaluated), an assertion, a non-null check. The
  // wrapper is pure exactly when the operand is.
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertion(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeOfExpression(node) ||
    ts.isVoidExpression(node)
  )
    return isPureExpression(node.expression, locals, owned, inert);
  if (ts.isCallExpression(node)) {
    const annotated = hasPureAnnotation(node);
    const identifier = ts.isIdentifier(node.expression) ? node.expression : null;
    const builtin =
      identifier !== null && PURE_CALLEES.has(identifier.text) && !locals.has(identifier.text);
    // A conversion calls ToString/ToNumber/ToBigInt, which runs the value's
    // own toString, valueOf or Symbol.toPrimitive.
    const conversion =
      identifier !== null &&
      CONVERSION_CALLEES.has(identifier.text) &&
      !locals.has(identifier.text);
    return (
      (annotated || builtin) &&
      isPureExpression(node.expression, locals, owned, inert) &&
      node.arguments.nodes.every((argument) => {
        if (ts.isSpreadElement(argument)) return false;
        if (!isPureExpression(argument, locals, owned, inert)) return false;
        return !conversion || isInertValue(argument, locals, owned, inert);
      })
    );
  }
  // `new X()` runs X's constructor (and class heritage/decorators), which
  // can do anything. Only the bundler PURE annotation, or a built-in
  // constructor that runs no user code, makes it pure.
  if (ts.isNewExpression(node)) {
    const builtin =
      ts.isIdentifier(node.expression) &&
      PURE_CALLEES.has(node.expression.text) &&
      !locals.has(node.expression.text);
    return (
      (hasPureAnnotation(node) || builtin) &&
      isPureExpression(node.expression, locals, owned, inert) &&
      (node.arguments?.nodes.every(
        (argument) =>
          !ts.isSpreadElement(argument) && isPureExpression(argument, locals, owned, inert),
      ) ??
        true)
    );
  }
  // A class expression evaluates its heritage, decorators and static blocks
  // where it appears, so it is never treated as inert.
  if (ts.isClassExpression(node)) return false;
  switch (node.kind) {
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.RegularExpressionLiteral:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.Identifier:
    case ts.SyntaxKind.ThisKeyword:
    case ts.SyntaxKind.ArrowFunction:
    case ts.SyntaxKind.FunctionExpression:
      return true;
    // A property READ can run a getter, which is code: only a value this
    // module created itself, a standard-library namespace, or a literal
    // receiver can be read safely.
    case ts.SyntaxKind.PropertyAccessExpression: {
      const access = node as ts.PropertyAccessExpression;
      return isGetterFreeRead(access, locals, owned);
    }
    case ts.SyntaxKind.ElementAccessExpression: {
      const access = node as ts.ElementAccessExpression;
      return (
        isGetterFreeRead(access, locals, owned) &&
        isPureExpression(access.argumentExpression, locals, owned, inert)
      );
    }
    case ts.SyntaxKind.PrefixUnaryExpression: {
      const unary = node as ts.PrefixUnaryExpression;
      return (
        isPureExpression(unary.operand, locals, owned, inert) &&
        (!COERCING_UNARY.has(unary.operator) || isInertValue(unary.operand, locals, owned, inert))
      );
    }
    case ts.SyntaxKind.PostfixUnaryExpression: {
      // `x++` calls valueOf/toString through the ToNumber conversion.
      return false;
    }
    case ts.SyntaxKind.BinaryExpression: {
      // The comma operator evaluates every operand in turn; compound
      // assignments write. Both run code, so neither is inert. An arithmetic,
      // relational or bitwise operator converts its operands, which runs the
      // value's own conversion code.
      const binary = node as ts.BinaryExpression;
      if (!isPureOperator(binary.operatorToken.kind)) return false;
      if (!isPureExpression(binary.left, locals, owned, inert)) return false;
      if (!isPureExpression(binary.right, locals, owned, inert)) return false;
      if (!COERCING_BINARY.has(binary.operatorToken.kind)) return true;
      return (
        isInertValue(binary.left, locals, owned, inert) &&
        isInertValue(binary.right, locals, owned, inert)
      );
    }
    case ts.SyntaxKind.ConditionalExpression: {
      const cond = node as ts.ConditionalExpression;
      return (
        isPureExpression(cond.condition, locals, owned, inert) &&
        isPureExpression(cond.whenTrue, locals, owned, inert) &&
        isPureExpression(cond.whenFalse, locals, owned, inert)
      );
    }
    case ts.SyntaxKind.TemplateExpression: {
      // An interpolation converts its value with ToString.
      const template = node as ts.TemplateExpression;
      return template.templateSpans.nodes.every(
        (span) =>
          isPureExpression(span.expression, locals, owned, inert) &&
          isInertValue(span.expression, locals, owned, inert),
      );
    }
    case ts.SyntaxKind.ArrayLiteralExpression:
      return (node as ts.ArrayLiteralExpression).elements.nodes.every((element) => {
        if (!ts.isSpreadElement(element)) return isPureExpression(element, locals, owned, inert);
        // A spread runs the value's iterator.
        return (
          isPureExpression(element.expression, locals, owned, inert) &&
          isInertValue(element.expression, locals, owned, inert)
        );
      });
    case ts.SyntaxKind.ObjectLiteralExpression:
      return (node as ts.ObjectLiteralExpression).properties.nodes.every((member) =>
        isPureObjectMember(member, locals, owned, inert),
      );
    default:
      return false;
  }
}

/** Standard-library namespaces whose members are plain data or own methods:
 * reading one does not run program code. A local or imported binding of the
 * same spelling is that binding instead. */
const PURE_READ_ROOTS: ReadonlySet<string> = new Set([
  "Math",
  "JSON",
  "Number",
  "String",
  "Boolean",
  "Object",
  "Array",
  "Symbol",
  "BigInt",
  "RegExp",
  "Date",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "Promise",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Reflect",
  "Intl",
  "console",
  "process",
  "Buffer",
  "URL",
  "URLSearchParams",
]);

/** A member read that cannot run a getter: the path is a value this module
 * created, its root is a standard-library namespace the program cannot
 * shadow, or the receiver is a primitive literal (whose own properties are
 * none, so the read answers a method or undefined). */
function isGetterFreeRead(
  access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  locals: ReadonlySet<string>,
  owned: ReadonlySet<string>,
): boolean {
  const path = pathOf(access);
  if (path !== null) {
    if (owned.has(path)) return true;
    const dot = path.indexOf(".");
    const root = dot === -1 ? path : path.slice(0, dot);
    return PURE_READ_ROOTS.has(root) && !locals.has(root);
  }
  let receiver: ts.Expression = access.expression;
  for (;;) {
    if (ts.isParenthesizedExpression(receiver) || ts.isNonNullExpression(receiver)) {
      receiver = receiver.expression;
      continue;
    }
    break;
  }
  return (
    ts.isStringLiteral(receiver) ||
    ts.isNumericLiteral(receiver) ||
    ts.isNoSubstitutionTemplateLiteral(receiver)
  );
}

/** A value whose READ, spread, destructuring or conversion runs no user
 * code: a literal, a value this module built without accessors, or a member
 * of a standard-library namespace. Anything that may carry a getter,
 * toString, valueOf or Symbol.iterator is not inert. */
function isInertValue(
  node: ts.Expression,
  locals: ReadonlySet<string> = EMPTY_LOCALS,
  owned: ReadonlySet<string> = EMPTY_OWNED,
  inert: ReadonlySet<string> = EMPTY_OWNED,
): boolean {
  let expr = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(expr) ||
      ts.isNonNullExpression(expr) ||
      ts.isAsExpression(expr) ||
      ts.isTypeAssertion(expr) ||
      ts.isSatisfiesExpression(expr)
    ) {
      expr = expr.expression;
      continue;
    }
    break;
  }
  switch (expr.kind) {
    case ts.SyntaxKind.NumericLiteral:
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
    case ts.SyntaxKind.RegularExpressionLiteral:
    case ts.SyntaxKind.BigIntLiteral:
    case ts.SyntaxKind.TrueKeyword:
    case ts.SyntaxKind.FalseKeyword:
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.ArrowFunction:
    case ts.SyntaxKind.FunctionExpression:
      return true;
    case ts.SyntaxKind.Identifier:
      return inert.has((expr as ts.Identifier).text);
    // A member of a standard-library namespace is plain data or its own
    // method; a value this module created may still override its own
    // conversion methods, so only the namespace form is inert.
    case ts.SyntaxKind.PropertyAccessExpression:
    case ts.SyntaxKind.ElementAccessExpression: {
      const path = pathOf(expr);
      if (path === null) return false;
      const dot = path.indexOf(".");
      const root = dot === -1 ? path : path.slice(0, dot);
      return PURE_READ_ROOTS.has(root) && !locals.has(root);
    }
    case ts.SyntaxKind.TemplateExpression:
      return (expr as ts.TemplateExpression).templateSpans.nodes.every((span) =>
        isInertValue(span.expression, locals, owned, inert),
      );
    case ts.SyntaxKind.PrefixUnaryExpression: {
      const unary = expr as ts.PrefixUnaryExpression;
      return (
        !COERCING_UNARY.has(unary.operator) || isInertValue(unary.operand, locals, owned, inert)
      );
    }
    case ts.SyntaxKind.ConditionalExpression: {
      const cond = expr as ts.ConditionalExpression;
      return (
        isInertValue(cond.whenTrue, locals, owned, inert) &&
        isInertValue(cond.whenFalse, locals, owned, inert)
      );
    }
    case ts.SyntaxKind.BinaryExpression: {
      const binary = expr as ts.BinaryExpression;
      if (!isPureOperator(binary.operatorToken.kind)) return false;
      return (
        isInertValue(binary.left, locals, owned, inert) &&
        isInertValue(binary.right, locals, owned, inert)
      );
    }
    case ts.SyntaxKind.ArrayLiteralExpression:
      return (expr as ts.ArrayLiteralExpression).elements.nodes.every((element) =>
        ts.isSpreadElement(element) ? false : isInertValue(element, locals, owned, inert),
      );
    case ts.SyntaxKind.ObjectLiteralExpression:
      return (expr as ts.ObjectLiteralExpression).properties.nodes.every((member) => {
        if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
          return false;
        }
        if (ts.isMethodDeclaration(member)) return true;
        if (ts.isShorthandPropertyAssignment(member)) {
          const name = member.name?.text;
          return name !== undefined && inert.has(name);
        }
        if (ts.isPropertyAssignment(member) && member.initializer !== undefined) {
          return isInertValue(member.initializer, locals, owned, inert);
        }
        if (ts.isSpreadAssignment(member))
          return isInertValue(member.expression, locals, owned, inert);
        return false;
      });
    default:
      return false;
  }
}

function isPureObjectMember(
  member: ts.ObjectLiteralElementLike,
  locals: ReadonlySet<string>,
  owned: ReadonlySet<string>,
  inert: ReadonlySet<string>,
): boolean {
  // Copying a spread source reads its own enumerable properties, so the
  // source must be inert.
  if (ts.isSpreadAssignment(member))
    return (
      isPureExpression(member.expression, locals, owned, inert) &&
      isInertValue(member.expression, locals, owned, inert)
    );
  if (ts.isPropertyAssignment(member)) {
    return (
      member.initializer !== undefined && isPureExpression(member.initializer, locals, owned, inert)
    );
  }
  if (ts.isShorthandPropertyAssignment(member)) return true;
  // Defining an accessor or method does not run it.
  if (
    ts.isMethodDeclaration(member) ||
    ts.isGetAccessorDeclaration(member) ||
    ts.isSetAccessorDeclaration(member)
  )
    return true;
  return false;
}

function isPureOperator(kind: ts.SyntaxKind): boolean {
  switch (kind) {
    case ts.SyntaxKind.CommaToken:
    case ts.SyntaxKind.EqualsToken:
    case ts.SyntaxKind.PlusEqualsToken:
    case ts.SyntaxKind.MinusEqualsToken:
    case ts.SyntaxKind.AsteriskEqualsToken:
    case ts.SyntaxKind.SlashEqualsToken:
    case ts.SyntaxKind.PercentEqualsToken:
    case ts.SyntaxKind.AsteriskAsteriskEqualsToken:
    case ts.SyntaxKind.LessThanLessThanEqualsToken:
    case ts.SyntaxKind.GreaterThanGreaterThanEqualsToken:
    case ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken:
    case ts.SyntaxKind.AmpersandEqualsToken:
    case ts.SyntaxKind.BarEqualsToken:
    case ts.SyntaxKind.CaretEqualsToken:
    case ts.SyntaxKind.BarBarEqualsToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      return false;
    default:
      return true;
  }
}
