/* Top-level await in an island module graph (matching Node 24).
 *
 * Node's `require(esm)` loads an ES module synchronously only when nothing
 * in the static module graph awaits at its top level. A graph that has one
 * such module is asynchronous: `require()` of it throws
 * ERR_REQUIRE_ASYNC_MODULE, while an `import` of it resolves after the graph
 * has evaluated. scriptc lowers an island import to `require` (or a
 * deferred load) on its own, so it has to make the same decision Node's
 * loader makes at run time — otherwise a package such as ink, whose
 * reconciler conditionally `await import`s devtools and whose yoga-layout
 * awaits its WebAssembly module, would be required synchronously and crash
 * with Node's own error.
 *
 * The decision is a syntax fact of the shipped files, so it is computed
 * from them at build time, following exactly the edges Node's ES module
 * loader follows:
 *
 * - the graph starts at the module the program imports (an ES module by its
 *   name, its package scope's `type`, or Node's syntax markers for an
 *   ambiguous `.js`/`.ts` file);
 * - its edges are static `import`/`export ... from` declarations, resolved
 *   with Node's import conditions (`.mjs`/`.js` names as written; bare
 *   specifiers through the package's `exports` map; `#` specifiers through
 *   its `imports` map). Dynamic `import()` is not an edge: it runs when the
 *   code that calls it runs, and does not make the importing module async
 *   by itself;
 * - a CommonJS module is a leaf: it cannot await at its top level, and the
 *   modules its `require()` calls load are loaded synchronously when it
 *   evaluates (an async one throws there, which is a failure of the island
 *   load, not an asynchronous graph);
 * - a module with an `await` or `for await` outside every function body is
 *   the graph's asynchronous member, and its name is what a build refusal
 *   would report.
 *
 * An edge this scan cannot resolve is left alone: Node would fail to link
 * the graph there, and the island load reports that failure itself. */
import { isBuiltin } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import type ts from "typescript5";
import { createRequire } from "node:module";
import { nearestPackageType, packageImportTarget, resolveBareModule } from "../frontend/resolve.js";
import { trackedReadFile, trackedRealpath } from "../frontend/input-tracker.js";

const require5 = createRequire(import.meta.url);

/** The first module of `entry`'s static ES-module graph that awaits at its
 * top level, or null when Node's `require(esm)` loads the graph
 * synchronously. `memo` keeps a build's repeated questions about the same
 * graph cheap (one entry per module file, the answer being the graph's TLA
 * member or null). */
export function islandGraphTopLevelAwait(
  entry: string,
  memo?: Map<string, string | null>,
): string | null {
  const parser = require5("typescript5") as typeof ts;
  const visited = new Set<string>();
  const queue: string[] = [];
  const start = trackedRealpath(entry) ?? entry;
  queue.push(start);
  let result: string | null = null;
  const remember = (value: string | null): void => {
    if (memo !== undefined) memo.set(start, value);
    result = value;
  };
  if (memo?.has(start)) return memo.get(start) ?? null;
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const text = trackedReadFile(file);
    // A file the build cannot read is Node's own failure at the load.
    if (text === null) continue;
    const parsed = parseModule(parser, file, text);
    if (parsed === null) continue;
    const { sf, format } = parsed;
    if (format === "commonjs") continue;
    if (hasTopLevelAwait(parser, sf)) {
      remember(file);
      return result;
    }
    for (const specifier of staticSpecifiers(parser, sf)) {
      const next = resolveImport(file, specifier);
      if (next !== null && !visited.has(next)) queue.push(next);
    }
  }
  remember(null);
  return result;
}

/** Whether an `import()` is the only load that answers the module
 * namespace Node's ES module loader builds. `require(esm)` answers it too,
 * except when the module's export surface includes a name
 * `'module.exports'`: Node then answers that export in place of the
 * namespace, and a default import reads undefined. The surface includes
 * the names a star re-export passes through, so the scan follows
 * `export * from` edges from the entry.
 *
 * Answers the file responsible (the graph's await member, or the entry)
 * or null when `require(esm)` answers the namespace. */
export function islandGraphNeedsImport(
  entry: string,
  memo?: Map<string, string | null>,
): string | null {
  const awaited = islandGraphTopLevelAwait(entry, memo);
  if (awaited !== null) return awaited;
  const start = trackedRealpath(entry) ?? entry;
  return exportsCjsFacade(start) ? start : null;
}

/** Whether the module or a star re-export it reaches exports the name
 * `'module.exports'`: Node's `require(esm)` returns that export instead of
 * the namespace. */
function exportsCjsFacade(start: string): boolean {
  const parser = require5("typescript5") as typeof ts;
  const visited = new Set<string>();
  const queue: string[] = [start];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    const text = trackedReadFile(file);
    if (text === null) continue;
    const parsed = parseModule(parser, file, text);
    if (parsed === null || parsed.format === "commonjs") continue;
    if (exportsModuleExports(parser, parsed.sf)) return true;
    // Only a bare star re-export passes another module's export names
    // through: `export { x } from` and `export * as ns from` name what
    // they export themselves.
    for (const stmt of parsed.sf.statements) {
      if (!parser.isExportDeclaration(stmt) || stmt.isTypeOnly || stmt.exportClause !== undefined)
        continue;
      const specifier = stmt.moduleSpecifier;
      if (specifier === undefined || !parser.isStringLiteralLike(specifier)) continue;
      const next = resolveImport(file, specifier.text);
      if (next !== null && !visited.has(next)) queue.push(next);
    }
  }
  return false;
}

/** Whether the module exports the literal name `'module.exports'`
 * (`export { x as 'module.exports' }`). */
function exportsModuleExports(parser: typeof ts, sf: ts.SourceFile): boolean {
  for (const stmt of sf.statements) {
    if (!parser.isExportDeclaration(stmt) || stmt.isTypeOnly) continue;
    const clause = stmt.exportClause;
    if (clause === undefined || !parser.isNamedExports(clause)) continue;
    for (const el of clause.elements) {
      const name = el.name;
      if (parser.isStringLiteral(name) && name.text === "module.exports") return true;
    }
  }
  return false;
}

interface ParsedModule {
  sf: ts.SourceFile;
  /** Node's format for the file: an explicit `type` or a module extension
   * decides; an ambiguous file is already an ES module when this scan
   * reached it through an import edge (Node resolves it as ESM or refuses
   * the link). */
  format: "module" | "commonjs";
}

/** The parsed module, or null for a file Node would not parse as a module
 * (JSON, a native addon, a data file). */
function parseModule(parser: typeof ts, file: string, text: string): ParsedModule | null {
  if (/\.(?:json|node)$/.test(file)) return null;
  const explicit = moduleFormat(file);
  if (explicit === "commonjs") {
    // Read only to follow nothing: a CommonJS file is a leaf for this scan.
    return { sf: parseText(parser, file, text), format: "commonjs" };
  }
  return { sf: parseText(parser, file, text), format: "module" };
}

function parseText(parser: typeof ts, file: string, text: string): ts.SourceFile {
  const scriptKind = file.endsWith(".tsx")
    ? parser.ScriptKind.TSX
    : file.endsWith(".jsx")
      ? parser.ScriptKind.JSX
      : /\.(?:[cm]?ts)$/.test(file)
        ? parser.ScriptKind.TS
        : parser.ScriptKind.JS;
  return parser.createSourceFile(
    file,
    text,
    parser.ScriptTarget.Latest,
    /* setParentNodes */ true,
    scriptKind,
  );
}

/** Node's explicit format for the file: an extension, else the nearest
 * package scope's `type`. Null when the file is ambiguous (Node's syntax
 * detection decides when it loads it). */
export function moduleFormat(file: string): "module" | "commonjs" | null {
  if (file.endsWith(".mjs") || file.endsWith(".mts")) return "module";
  if (file.endsWith(".cjs") || file.endsWith(".cts")) return "commonjs";
  return nearestPackageType(file);
}

/** Whether the module awaits outside every function body: `await` or
 * `for await` at its top level. */
function hasTopLevelAwait(parser: typeof ts, sf: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (node !== sf && parser.isFunctionLike(node)) return;
    if (
      node.kind === parser.SyntaxKind.AwaitExpression ||
      (node.kind === parser.SyntaxKind.ForOfStatement &&
        (node as ts.ForOfStatement).awaitModifier !== undefined)
    ) {
      found = true;
      return;
    }
    parser.forEachChild(node, visit);
  };
  parser.forEachChild(sf, visit);
  return found;
}

/** The specifiers of the module's static `import`/`export ... from`
 * declarations, in source order. A non-literal specifier can only be
 * `import` of a string at run time; nothing else is a static edge. */
function staticSpecifiers(parser: typeof ts, sf: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const stmt of sf.statements) {
    if (parser.isImportDeclaration(stmt) || parser.isExportDeclaration(stmt)) {
      const specifier = stmt.moduleSpecifier;
      if (specifier !== undefined && parser.isStringLiteralLike(specifier))
        out.push(specifier.text);
    }
  }
  return out;
}

/** The file Node's ES module loader resolves `specifier` to from `file`, or
 * null when the scan leaves the answer to Node (a built-in, a URL, a
 * specifier nothing installed resolves). */
function resolveImport(file: string, specifier: string): string | null {
  if (isBuiltin(specifier)) return null;
  let target: string | null = null;
  if (specifier.startsWith("./") || specifier.startsWith("../") || isAbsolute(specifier)) {
    target = resolve(dirname(file), specifier);
  } else if (specifier.startsWith("#")) {
    const mapped = packageImportTarget(file, specifier);
    if (mapped === null) return null;
    target = mapped.startsWith("./")
      ? resolve(packageDirectoryOf(file), mapped)
      : resolveBareImport(file, mapped);
  } else if (specifier.startsWith("file:")) {
    try {
      target = require5("node:url").fileURLToPath(specifier) as string;
    } catch {
      return null;
    }
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier)) {
    // A data: or other URL module: Node loads it, but it is not a file the
    // island tree ships.
    return null;
  } else {
    target = resolveBareImport(file, specifier);
  }
  if (target === null) return null;
  return trackedRealpath(target) ?? target;
}

function resolveBareImport(file: string, specifier: string): string | null {
  const answer = resolveBareModule(file, specifier, "runtime-js", "import");
  return answer === null ? null : answer.typesFile;
}

/** The directory of the package scope that holds `file` (for an `imports`
 * map target, which is written relative to the package root). */
function packageDirectoryOf(file: string): string {
  let dir = dirname(resolve(file));
  for (;;) {
    if (trackedReadFile(dir === "" ? "package.json" : `${dir}/package.json`) !== null) return dir;
    const parent = dirname(dir);
    if (parent === dir) return dirname(resolve(file));
    dir = parent;
  }
}
