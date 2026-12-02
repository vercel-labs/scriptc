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
 * The parse comes from the host (node-islands/host.ts, tla-syntax.ts): the
 * syntax service the compiler already ships, so the self-hosted compiler
 * scans with the same parser as the Node-hosted one. A host without a
 * parser answers no graph facts, and the scan then treats an ES module
 * island as possibly asynchronous — the load still resolves, only a
 * synchronous graph pays one job's wait instead of crashing at run time.
 *
 * An edge this scan cannot resolve is left alone: Node would fail to link
 * the graph there, and the island load reports that failure itself. */
import { isBuiltin } from "node:module";
import { dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nearestPackageType, packageImportTarget, resolveBareModule } from "../frontend/resolve.js";
import { trackedReadFile, trackedRealpath } from "../frontend/input-tracker.js";
import { islandBuildHost } from "./host.js";
import type { IslandModuleSyntax } from "./tla-syntax.js";

/** A syntax scan of one module file, or null when the host has no parser. */
export type IslandSyntaxScan = (file: string, text: string) => IslandModuleSyntax | null;

/** The first module of `entry`'s static ES-module graph that awaits at its
 * top level, or null when Node's `require(esm)` loads the graph
 * synchronously. `memo` keeps a build's repeated questions about the same
 * graph cheap (one entry per module file, the answer being the graph's TLA
 * member or null). `syntax` overrides the host's parser (tests). */
export function islandGraphTopLevelAwait(
  entry: string,
  memo?: Map<string, string | null>,
  syntax?: IslandSyntaxScan,
): string | null {
  const start = trackedRealpath(entry) ?? entry;
  if (memo?.has(start)) return memo.get(start) ?? null;
  const scan = syntax ?? islandBuildHost().moduleSyntax;
  const remember = (value: string | null): string | null => {
    memo?.set(start, value);
    return value;
  };
  // No parser: an ES module island may await, so it loads asynchronously.
  // A CommonJS file cannot, so Node's synchronous load (and error) stays.
  if (scan === undefined) return remember(moduleFormat(start) === "commonjs" ? null : start);
  const visited = new Set<string>();
  const queue: string[] = [start];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    // A file Node would not parse as a module (JSON, a native addon) has no
    // JavaScript graph to follow.
    if (/\.(?:json|node)$/.test(file)) continue;
    if (moduleFormat(file) === "commonjs") continue;
    const text = trackedReadFile(file);
    // A file the build cannot read is Node's own failure at the load.
    if (text === null) continue;
    const facts = scan(file, text);
    // A parse the host refuses is Node's own syntax error at the load.
    if (facts === null) continue;
    if (facts.topLevelAwait) return remember(file);
    for (const specifier of facts.specifiers) {
      const next = resolveImport(file, specifier);
      if (next !== null && !visited.has(next)) queue.push(next);
    }
  }
  return remember(null);
}

/** Node's explicit format for the file: an extension, else the nearest
 * package scope's `type`. Null when the file is ambiguous (Node's syntax
 * detection decides when it loads it). */
export function moduleFormat(file: string): "module" | "commonjs" | null {
  if (file.endsWith(".mjs") || file.endsWith(".mts")) return "module";
  if (file.endsWith(".cjs") || file.endsWith(".cts")) return "commonjs";
  return nearestPackageType(file);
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
      target = fileURLToPath(specifier);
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
