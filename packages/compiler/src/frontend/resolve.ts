/* scriptc's OWN module resolver — the bounded reimplementation of the three
 * ts.resolve* entry points the program lifecycle leans on, for the TS7 world.
 * Pure strings and node:fs — no AST, checker, or enum objects from either
 * TypeScript world cross this module, so both lanes may share it.
 *
 * The contract is PARITY with typescript@5.9.3's answers under scriptc's
 * fixed resolution options plus the project's `paths` and `customConditions`
 * (moduleResolution bundler, allowJs, checkJs, resolveJsonModule,
 * allowImportingTsExtensions — program.ts's COMPILER_OPTIONS): candidate
 * lists below are transcribed from probed failedLookupLocations of
 * ts.resolveModuleName / the resolved answers on
 * the fixture tree, and the resolver parity suite (test/ts7/resolver-
 * parity.test.ts) sweeps every specifier of the whole corpus through BOTH
 * implementations and requires identical answers. Change 5.9.3's options
 * and these tables are wrong — that is what the suite is for. */

import { dirname, isAbsolute, join, resolve } from "node:path";
import { compilerOwnedFileName } from "./dts-paths.js";
import {
  isNpmStaticPackage,
  npmStaticActive,
  npmStaticPackageOfPath,
  npmStaticTransformPkgJson,
} from "./npm-static.js";
import { packageJsonString, parsePackageJson } from "./package-json.js";
import {
  clearPackageShimCaches,
  isUnloadedPackage,
  packageShimFor,
  throughBundledShimForwarder,
} from "./package-shims.js";
import {
  isProvenanceSourceFile,
  provenanceEntryFor,
  provenancePublishedSpecifier,
  provenanceRealmEntry,
  provenanceStrictLane,
} from "./provenance-registry.js";
import { SCRIPTC_CONDITION, scriptcConditionFirst } from "./scriptc-condition.js";
import {
  trackedAccessibleEntries,
  trackedDirectoryExists,
  trackedExists,
  trackedFileExists,
  trackedReadFile,
  trackedRealpath,
} from "./input-tracker.js";
import { isRelativeSpecifier, packageNameOfSpecifier } from "./workspace-registry.js";
import { typePatchFileExists } from "./type-patches/layer.js";

function isFile(path: string): boolean {
  // A declaration entry a project type patch supplies (type-patches/layer.ts).
  return trackedFileExists(path) || typePatchFileExists(path);
}

function isDirectory(path: string): boolean {
  return trackedDirectoryExists(path);
}

function realpathOr(path: string): string {
  return normalizeResolvedPath(trackedRealpath(path) ?? path);
}

/** TypeScript exposes resolved file names in its platform-independent path
 * spelling, including on Windows where node:path and node:fs use `\\`.
 * Keep native paths while probing, then normalize every resolver answer at
 * the boundary so TS5 and TS7 callers observe the same contract. */
function normalizeResolvedPath(path: string): string {
  return path.replaceAll("\\", "/");
}

function normalizeResolvedAnswer(path: string | null): string | null {
  return path === null ? null : normalizeResolvedPath(path);
}

interface PkgJson {
  name?: string;
  version?: string;
  type?: string;
  types?: string;
  typings?: string;
  main?: string;
  imports?: unknown;
  exports?: unknown;
  /** The workspace ROOT's member declaration: an array of directory globs
   * (or `{ packages: [...] }` — the tool-config twin of the same field). */
  workspaces?: unknown;
  /** The package's own scriptc settings: `{ "source": true }` marks a
   * source package (isSourcePackagePath). */
  scriptc?: unknown;
}

const pkgJsonCache = new Map<string, PkgJson | null>();

/** A manifest's typed view of its parsed fields. Node ignores a field whose
 * value is not the type it reads the field as, so a non-string `main` is
 * simply absent. */
function pkgJsonFromFields(fields: Record<string, unknown>): PkgJson {
  const pkg: PkgJson = {};
  const name = packageJsonString(fields, "name");
  if (name !== undefined) pkg.name = name;
  const version = packageJsonString(fields, "version");
  if (version !== undefined) pkg.version = version;
  const type = packageJsonString(fields, "type");
  if (type !== undefined) pkg.type = type;
  const types = packageJsonString(fields, "types");
  if (types !== undefined) pkg.types = types;
  const typings = packageJsonString(fields, "typings");
  if (typings !== undefined) pkg.typings = typings;
  const main = packageJsonString(fields, "main");
  if (main !== undefined) pkg.main = main;
  if (fields["imports"] !== undefined) pkg.imports = fields["imports"];
  if (fields["exports"] !== undefined) pkg.exports = fields["exports"];
  if (fields["workspaces"] !== undefined) pkg.workspaces = fields["workspaces"];
  if (fields["scriptc"] !== undefined) pkg.scriptc = fields["scriptc"];
  return pkg;
}

function pkgJsonOf(dir: string): PkgJson | null {
  let cached = pkgJsonCache.get(dir);
  if (cached === undefined) {
    const path = join(dir, "package.json");
    let parsed: PkgJson | null = null;
    if (trackedExists(path)) {
      const text = trackedReadFile(path);
      const fields = text === null ? null : parsePackageJson(text);
      parsed = fields === null ? null : pkgJsonFromFields(fields);
    }
    cached = parsed;
    pkgJsonCache.set(dir, cached);
  }
  return cached;
}

/* ── workspace member declarations ───────────────────────────────────────
 *
 * Most workspace installs LINK internal packages into node_modules, so a
 * resolved answer's realpath escapes node_modules and withWorkspace (below)
 * classifies it from the link alone. Workspace trees that COPY instead of
 * symlink leave the realpath inside node_modules — but the tree still
 * declares its members: the workspace ROOT's package.json "workspaces"
 * globs. These helpers answer the declared member directory for a package
 * NAME, so a copied install classifies workspace-linked exactly like a
 * symlinked one. */

/** The "workspaces" patterns of a package.json — the array form or the
 * `{ packages: [...] }` object twin. Null when absent/malformed. */
function workspacePatternsOf(pkg: PkgJson | null): string[] | null {
  const raw =
    pkg === null
      ? undefined
      : Array.isArray(pkg.workspaces)
        ? pkg.workspaces
        : typeof pkg.workspaces === "object" && pkg.workspaces !== null
          ? (pkg.workspaces as { packages?: unknown }).packages
          : undefined;
  if (!Array.isArray(raw)) return null;
  const patterns = raw.filter((p): p is string => typeof p === "string" && !p.startsWith("!"));
  return patterns.length > 0 ? patterns : null;
}

/** Expands one workspaces glob under `root` to existing directories.
 * Segment-wise: `*` expands one directory level, everything else is
 * literal — the "packages/*" convention (a trailing "/" is tolerated;
 * node_modules never enumerates). Directories only. */
function expandWorkspacePattern(root: string, pattern: string): string[] {
  let dirs = [root];
  for (const seg of pattern.split("/")) {
    if (seg === "" || seg === ".") continue;
    const next: string[] = [];
    for (const dir of dirs) {
      if (seg === "*") {
        const entries = trackedAccessibleEntries(dir)?.directories ?? [];
        for (const e of entries) {
          if (e === "node_modules" || e.startsWith(".")) continue;
          const child = join(dir, e);
          if (isDirectory(child)) next.push(child);
        }
      } else {
        const child = join(dir, seg);
        if (isDirectory(child)) next.push(child);
      }
    }
    dirs = next;
  }
  return dirs.filter((d) => d !== root);
}

/** Declared workspace members by package NAME under a workspaces-bearing
 * root — each glob-matched directory whose package.json carries a name.
 * Cached per root (one compile's view; clearResolveCaches resets). */
const workspaceMembersCache = new Map<string, Map<string, string>>();

function workspaceMembersOf(root: string, patterns: string[]): Map<string, string> {
  let members = workspaceMembersCache.get(root);
  if (members === undefined) {
    members = new Map();
    for (const pattern of patterns) {
      for (const dir of expandWorkspacePattern(root, pattern)) {
        const name = pkgJsonOf(dir)?.name;
        if (typeof name === "string" && name !== "" && !members.has(name)) members.set(name, dir);
      }
    }
    workspaceMembersCache.set(root, members);
  }
  return members;
}

/** The declared workspace-member directory for `packageName`, found by
 * walking UP from the directory holding the node_modules that answered —
 * the nearest workspaces-bearing package.json decides (workspace roots
 * don't nest; a root whose globs don't name the package answers null).
 * Realpath'd like the symlink classification stamps. */
function workspaceMemberDirOf(fromDir: string, packageName: string): string | null {
  for (let dir = fromDir; ;) {
    const patterns = workspacePatternsOf(pkgJsonOf(dir));
    if (patterns !== null) {
      const member = workspaceMembersOf(dir, patterns).get(packageName);
      return member !== undefined ? realpathOr(member) : null;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/* ── relative specifiers ─────────────────────────────────────────────────
 *
 * Probed 5.9.3 bundler candidate orders (failedLookupLocations, exhaustive
 * for each specifier shape; "stem" is the specifier minus its extension):
 *   ./x       → x.ts x.tsx x.d.ts x.js x.jsx, then directory
 *   ./x.js    → stem+[.ts .tsx .d.ts .js .jsx], x.js+[.ts .tsx .d.ts .js
 *               .jsx], then directory   (.ts and .tsx specifiers identical:
 *               the exact name sits in the first group)
 *   ./x.jsx   → stem+[.tsx .ts .d.ts .jsx .js], then as above
 *   ./x.mjs   → stem+[.mts .d.mts .mjs], full-name group, directory
 *   ./x.cjs   → stem+[.cts .d.cts .cjs], full-name group, directory
 *   ./x.json  → stem+.d.json.ts, x.json, full-name group, directory
 * Directory: package.json probed (types/typings, then main, each resolved
 * like a relative FILE), then index.[ts tsx d.ts js jsx]. */

const TS_FIRST = [".ts", ".tsx", ".d.ts", ".js", ".jsx"];
const TSX_FIRST = [".tsx", ".ts", ".d.ts", ".jsx", ".js"];

/** The extension-substitution group for a specifier, or null when the
 * specifier's extension is unrecognized (full-name candidates only). */
function substitutionCandidates(base: string): string[] {
  const stemOf = (ext: string): string => base.slice(0, -ext.length);
  for (const ext of [".ts", ".js"]) {
    if (base.endsWith(ext)) return TS_FIRST.map((e) => stemOf(ext) + e);
  }
  for (const ext of [".tsx", ".jsx"]) {
    if (base.endsWith(ext)) return TSX_FIRST.map((e) => stemOf(ext) + e);
  }
  if (base.endsWith(".mts") || base.endsWith(".mjs")) {
    const stem = stemOf(".mjs");
    return [stem + ".mts", stem + ".d.mts", stem + ".mjs"];
  }
  if (base.endsWith(".cts") || base.endsWith(".cjs")) {
    const stem = stemOf(".cjs");
    return [stem + ".cts", stem + ".d.cts", stem + ".cjs"];
  }
  if (base.endsWith(".json")) {
    return [stemOf(".json") + ".d.json.ts", base];
  }
  return [];
}

/** Loads `base` as a FILE with 5.9.3's bundler candidate order: the
 * extension-substitution group when the extension is recognized, then the
 * full name with every extension appended. */
function loadAsFile(base: string): string | null {
  for (const candidate of substitutionCandidates(base)) {
    if (isFile(candidate)) return candidate;
  }
  for (const ext of TS_FIRST) {
    if (isFile(base + ext)) return base + ext;
  }
  return null;
}

/** The source file a worker entry path runs. Node's worker loader takes the
 * path as given, without directory or extension probing, but a JavaScript
 * spelling of a TypeScript source answers that source exactly as a relative
 * static import does (`./task.js` → task.ts). Declaration files never run.
 * Null when no candidate exists. */
export function resolveWorkerEntrySource(path: string): string | null {
  for (const candidate of substitutionCandidates(path)) {
    if (/\.d\.(?:[mc]?ts|json\.ts)$/.test(candidate)) continue;
    if (isFile(candidate)) return candidate;
  }
  return isFile(path) ? path : null;
}

/** Loads `base` as a DIRECTORY: package.json types/typings then main (each
 * like a relative file), then the index files. */
function loadAsDirectory(base: string): string | null {
  if (!isDirectory(base)) return null;
  const pkg = pkgJsonOf(base);
  if (pkg) {
    for (const field of [pkg.types, pkg.typings, pkg.main]) {
      if (typeof field === "string" && field !== "") {
        const target = join(base, field);
        const viaFile = loadAsFile(target) ?? (isFile(target) ? target : null);
        if (viaFile) return viaFile;
      }
    }
  }
  for (const ext of TS_FIRST) {
    const idx = join(base, "index" + ext);
    if (isFile(idx)) return idx;
  }
  return null;
}

let projectRealmPkgJson: string | null = null;
/** `projectRealmPkgJson === null` is a realm of its own (an entry outside
 * every package.json), so "no package.json" and "no compile yet" need
 * separate states. */
let projectRealmSet = false;
const packageImportTwins = new Map<string, string>();

export function setProjectRealm(entryPath: string): void {
  packageImportTwins.clear();
  projectRealmPkgJson = nearestPkgJsonPath(entryPath);
  projectRealmSet = true;
}

/** Declaration file extensions and the runtime file Node loads for each. */
const DTS_RUNTIME_SIBLINGS: readonly (readonly [string, string])[] = [
  [".d.ts", ".js"],
  [".d.mts", ".mjs"],
  [".d.cts", ".cjs"],
];

/** A local package imported from another project can name its own runtime
 * JavaScript through #imports. Admit only the exact sibling its map names,
 * not every declaration in the imported package's realm. */
export function registerPackageImportTwin(
  from: string,
  specifier: string,
  declaration: string,
): string | null {
  if (isNodeModulesPath(declaration)) return null;
  const realm = nearestPkgJsonPath(from);
  if (realm === null || realm !== nearestPkgJsonPath(declaration)) return null;
  const dir = dirname(realm);
  const target = resolvePackageImports(pkgJsonOf(dir)?.imports, specifier, EXPORT_CONDITIONS);
  if (!target?.startsWith("./")) return null;
  const sibling = dtsRuntimeSibling(declaration);
  if (sibling === null || sibling !== normalizeResolvedPath(join(dir, target))) return null;
  packageImportTwins.set(declaration, sibling);
  return sibling;
}

export function projectDtsRuntimeSibling(path: string): string | null {
  const imported = packageImportTwins.get(path);
  if (imported !== undefined) return imported;
  // A source package (isSourcePackagePath) is a realm of program sources of
  // its own, installed or linked: its declarations type the JavaScript it
  // compiles, as the project's do.
  const realm = nearestPkgJsonPath(path);
  const sourceRealm = realm !== null && isSourcePackageDir(dirname(realm));
  if (!sourceRealm && (path.includes("/node_modules/") || path.includes("\\node_modules\\")))
    return null;
  // A project without any package.json is one realm, exactly like a project
  // inside one: its declarations and their runtime siblings walk up to
  // nothing. Only a declaration whose nearest package.json is the entry's
  // own realm answers — a nested realm keeps its declarations.
  if (!sourceRealm && (!projectRealmSet || realm !== projectRealmPkgJson)) return null;
  return dtsRuntimeSibling(path);
}

function dtsRuntimeSibling(path: string): string | null {
  for (const [declaration, runtime] of DTS_RUNTIME_SIBLINGS) {
    if (!path.endsWith(declaration)) continue;
    const sibling = path.slice(0, -declaration.length) + runtime;
    return isFile(sibling) ? sibling : null;
  }
  return null;
}

/** The declaration a project runtime file answers to (`lib.js` ->
 * `lib.d.ts`): the same-stem declaration whose runtime sibling this file
 * is under the project realm rule. Null for a runtime file with no such
 * declaration (or one outside the program's realm). */
export function projectDeclarationSiblingOf(runtimePath: string): string | null {
  for (const [declaration, runtime] of DTS_RUNTIME_SIBLINGS) {
    if (!runtimePath.endsWith(runtime)) continue;
    const candidate = runtimePath.slice(0, -runtime.length) + declaration;
    if (!isFile(candidate)) return null;
    return projectDtsRuntimeSibling(candidate) !== null ? normalizeResolvedPath(candidate) : null;
  }
  return null;
}

/** Active tsconfig `paths` mappings for the program being compiled. The
 * targets are absolute: program.ts resolves them against the real config's
 * baseUrl/config directory before handing the same map to tsgo's synthesized
 * config and this resolver. Keeping the normalized map here prevents the
 * checker and lowering from resolving the same bare project specifier in
 * different coordinate systems. */
let projectPathMappings: Readonly<Record<string, readonly string[]>> | null = null;

export function setProjectPathMappings(
  paths: Readonly<Record<string, readonly string[]>> | null,
): void {
  projectPathMappings = paths;
}

function resolveViaProjectPaths(specifier: string): string | null {
  if (projectPathMappings === null) return null;
  let match: { key: string; targets: readonly string[]; prefix: string; suffix: string } | null =
    null;
  for (const [key, targets] of Object.entries(projectPathMappings)) {
    const star = key.indexOf("*");
    if (star < 0) {
      if (key === specifier) {
        match = { key, targets, prefix: key, suffix: "" };
        break;
      }
      continue;
    }
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (
      specifier.startsWith(prefix) &&
      specifier.length >= prefix.length + suffix.length &&
      specifier.endsWith(suffix) &&
      (match === null || (match.key.includes("*") && prefix.length > match.prefix.length))
    ) {
      match = { key, targets, prefix, suffix };
    }
  }
  if (match === null) return null;
  const wildcard = match.key.includes("*")
    ? specifier.slice(match.prefix.length, specifier.length - match.suffix.length)
    : "";
  for (const target of match.targets) {
    const candidate = target.includes("*") ? target.split("*").join(wildcard) : target;
    const answer =
      loadAsFile(candidate) ?? loadAsDirectory(candidate) ?? (isFile(candidate) ? candidate : null);
    if (answer !== null) return projectDtsRuntimeSibling(answer) ?? answer;
  }
  return null;
}

/** Resolves a RELATIVE import specifier from `fromFile` the way 5.9.3's
 * ts.resolveModuleName does under scriptc's options. Returns the resolved
 * absolute path (not realpath'd — matching 5.9.3, which keeps in-project
 * paths as spelled), or null. */
export function resolveRelativeModule(fromFile: string, specifier: string): string | null {
  const base = resolve(dirname(resolve(fromFile)), specifier);
  // Inside an opted-in --npm-static package, relative edges resolve to the
  // shipped JS, never to a sibling declaration twin: the .d.ts is the
  // claim, the JS is the code that compiles (npm-static.ts — the tsgo
  // host hides the same files, so both worlds answer the JS).
  if (npmStaticPackageOfPath(resolve(fromFile)) !== null) {
    return normalizeResolvedAnswer(loadAsJsFile(base) ?? loadAsJsDirectory(base));
  }
  const answer = loadAsFile(base) ?? loadAsDirectory(base);
  // A project declaration TWIN answers its runtime sibling (see
  // projectDtsRuntimeSibling — Node's truth for project code).
  if (answer !== null) {
    const sibling = projectDtsRuntimeSibling(answer);
    if (sibling !== null) return normalizeResolvedPath(sibling);
  }
  return normalizeResolvedAnswer(answer);
}

/** A relative or absolute specifier (a path, not a package name). */
export function isPathSpecifier(specifier: string): boolean {
  return isRelativeSpecifier(specifier) || isAbsolute(specifier);
}

/** Node's RUNTIME resolution of a relative or absolute specifier inside the
 * project: the exact file, with no extension substitution, no extension
 * appending and no directory index — `./a.js` names `a.js` or nothing,
 * whatever `a.ts` is (results/designs/island-dynamic-subgraphs/SPEC.md
 * §3.2). A bounded dynamic-load value follows this answer because the load
 * happens at run time under Node's rules, unlike a literal site, which the
 * checker resolved at build time. Null when there is no such file. */
export function resolveNodeRuntimeModule(fromFile: string, specifier: string): string | null {
  if (!isPathSpecifier(specifier)) return null;
  const base = resolve(dirname(resolve(fromFile)), specifier);
  // A directory import is ERR_UNSUPPORTED_DIR_IMPORT in Node's ESM loader:
  // it names no module file.
  if (isDirectory(base) || !isFile(base)) return null;
  return normalizeResolvedPath(base);
}

/** The JS-only twin of loadAsFile for --npm-static package internals:
 * exact file first (JS/JSON only), then Node's extension candidates —
 * declaration files never answer. */
function loadAsJsFile(base: string): string | null {
  if (/\.(js|mjs|cjs|jsx|json)$/.test(base) && isFile(base)) return base;
  for (const ext of [".js", ".json", ".mjs", ".cjs"]) {
    if (isFile(base + ext)) return base + ext;
  }
  return null;
}

/** The JS-only twin of loadAsDirectory: package.json "main" (types/typings
 * deliberately skipped), then the JS index files. */
function loadAsJsDirectory(base: string): string | null {
  if (!isDirectory(base)) return null;
  const pkg = pkgJsonOf(base);
  if (pkg && typeof pkg.main === "string" && pkg.main !== "") {
    const viaFile = loadAsJsFile(join(base, pkg.main));
    if (viaFile) return viaFile;
  }
  for (const ext of [".js", ".json", ".mjs", ".cjs"]) {
    const idx = join(base, "index" + ext);
    if (isFile(idx)) return idx;
  }
  return null;
}

/* ── bare specifiers (npm types) ─────────────────────────────────────────
 *
 * Probed 5.9.3 order per node_modules directory walking up from the
 * importer: the package directory (exports map with the bundler condition
 * set {types, import, default} in object-key order; else types/typings/
 * main; else subpath as a file; else index), then node_modules/<spec> as a
 * bare FILE (.ts .tsx .d.ts), then the mangled @types package. JavaScript
 * is NEVER a candidate inside node_modules (probed: no .js/.jsx in any
 * failedLookupLocations there), so substitution maps .js targets to their
 * declaration twins only. */

/** The conditions 5.9.3's bundler resolution enables for import sites
 * (probed: "module"/"node"/"browser"/"bundler" keys are NOT matched), and
 * scriptc's own: the checker's host serves each manifest with the scriptc
 * branch under those keys (scriptc-condition.ts), so the declarations and
 * sources this world finds are the ones the checker types. */
const DEFAULT_EXPORT_CONDITIONS = new Set(["types", "import", "default", SCRIPTC_CONDITION]);
const EXPORT_CONDITIONS = new Set(DEFAULT_EXPORT_CONDITIONS);
let customModes: readonly string[] = [];

export function projectModeConditions(): readonly string[] {
  return customModes;
}

/** Project conditions augment the checker's bundler conditions, not the
 * separate runtime conditions for static npm packages or Node. */
export function setProjectCustomConditions(conditions: readonly string[] | undefined): void {
  customModes = conditions?.filter((key) => key === "require" || key === "import") ?? [];
  EXPORT_CONDITIONS.clear();
  for (const condition of DEFAULT_EXPORT_CONDITIONS) EXPORT_CONDITIONS.add(condition);
  if (conditions) for (const condition of conditions) EXPORT_CONDITIONS.add(condition);
}

export function hasProjectCustomConditions(): boolean {
  return customModes.length > 0 || EXPORT_CONDITIONS.size > DEFAULT_EXPORT_CONDITIONS.size;
}

/** The bundler condition set minus "types" — what an opted-in --npm-static
 * package resolves with (its declarations are hidden from resolution; the
 * runtime JS is the compile target). Mirrors the types-stripped
 * package.json the tsgo host serves for the same package. */
const JS_ONLY_CONDITIONS = new Set(["import", "default", SCRIPTC_CONDITION]);
const JS_REQUIRE_CONDITIONS = new Set(["require", "default", SCRIPTC_CONDITION]);

function staticConditions(kind: "import" | "require"): ReadonlySet<string> {
  return kind === "require" ? JS_REQUIRE_CONDITIONS : JS_ONLY_CONDITIONS;
}

function staticRuntimeManifest(pkg: PkgJson, dir: string): PkgJson {
  // The transform replaces the imports and exports maps, leaving the cached
  // originals available to the declaration checker. A target the package
  // names but does not ship cannot answer the native import slot, so the
  // transform keeps Node's own branch for it (the same answer the fs shadow
  // serves the checker through npm-static.ts).
  const manifest = { ...pkg };
  npmStaticTransformPkgJson(manifest, false, (target) => isFile(join(dir, target)));
  return manifest;
}

/** Node's ESM runtime conditions. Source-only workspace detection follows
 * the executable branch rather than the checker-only "types" branch. */
const RUNTIME_IMPORT_CONDITIONS = new Set(["import", "node", "default", SCRIPTC_CONDITION]);

/** Node's PACKAGE_TARGET_RESOLVE outcome: a resolved target, an invalid
 * target, an explicit null ("not exported"), or no match at all. */
export type ExportOutcome =
  | { kind: "target"; target: string }
  | { kind: "invalid"; target: string }
  | { kind: "null" }
  | { kind: "missing" };

/** package.json "exports" lookup: exact subpath keys, then '*' patterns
 * ranked by Node's PATTERN_KEY_COMPARE (longest literal prefix wins, an equal
 * prefix breaks toward the longer key, and a key holding more than one '*'
 * matches nothing), condition objects matched against the supplied set in
 * object-key order (a scriptc entry first, behind a types entry the set
 * matches), arrays first-resolvable. Returns the target path relative to the
 * package directory, or null. */
export function resolveExports(
  exports: unknown,
  subpath: string,
  conditions: ReadonlySet<string>,
): string | null {
  const outcome = resolveExportsOutcome(exports, subpath, conditions, () => false);
  return outcome.kind === "target" ? outcome.target : null;
}

export function resolveExportsOutcome(
  exports: unknown,
  subpath: string,
  conditions: ReadonlySet<string>,
  invalidTarget: (target: string) => boolean,
): ExportOutcome {
  const resolveTarget = (target: unknown, wildcard: string | null): ExportOutcome => {
    if (target === null) return { kind: "null" };
    if (typeof target === "string") {
      const resolved = wildcard === null ? target : target.split("*").join(wildcard);
      return invalidTarget(resolved)
        ? { kind: "invalid", target: resolved }
        : { kind: "target", target: resolved };
    }
    if (Array.isArray(target)) {
      if (target.length === 0) return { kind: "null" };
      let last: ExportOutcome = { kind: "missing" };
      for (const entry of target) {
        const r = resolveTarget(entry, wildcard);
        if (r.kind === "target") return r;
        if (r.kind === "invalid" || r.kind === "null") last = r;
      }
      return last;
    }
    if (target && typeof target === "object") {
      const entries = Object.entries(target);
      const ordered = conditions.has(SCRIPTC_CONDITION)
        ? scriptcConditionFirst(entries, conditions.has("types"))
        : entries;
      for (const [key, value] of ordered) {
        if (key.startsWith(".")) continue;
        if (conditions.has(key)) {
          const r = resolveTarget(value, wildcard);
          if (r.kind === "missing") continue;
          return r;
        }
      }
    }
    return { kind: "missing" };
  };
  if (typeof exports === "string" || Array.isArray(exports)) {
    return subpath === "." ? resolveTarget(exports, null) : { kind: "missing" };
  }
  if (exports && typeof exports === "object") {
    const map = exports as Record<string, unknown>;
    const keys = Object.keys(map);
    if (!keys.every((k) => k.startsWith("."))) {
      return subpath === "." ? resolveTarget(exports, null) : { kind: "missing" };
    }
    if (Object.prototype.hasOwnProperty.call(map, subpath)) {
      return resolveTarget(map[subpath], null);
    }
    let best: { key: string; prefix: string; suffix: string } | null = null;
    for (const key of keys) {
      const star = key.indexOf("*");
      // Node's PACKAGE_EXPORTS_RESOLVE only treats a key with a single '*'
      // as a pattern (PATTERN_KEY_COMPARE's lastIndexOf check).
      if (star < 0 || key.lastIndexOf("*") !== star) continue;
      const prefix = key.slice(0, star);
      const suffix = key.slice(star + 1);
      if (
        subpath.startsWith(prefix) &&
        subpath.length >= prefix.length + suffix.length &&
        subpath.endsWith(suffix) &&
        (!best ||
          prefix.length > best.prefix.length ||
          (prefix.length === best.prefix.length && key.length > best.key.length))
      ) {
        best = { key, prefix, suffix };
      }
    }
    if (!best) return { kind: "missing" };
    const wildcard = subpath.slice(best.prefix.length, subpath.length - best.suffix.length);
    return resolveTarget(map[best.key], wildcard);
  }
  return { kind: "missing" };
}

/* ── project imports (package.json "imports" / self-name "exports") ─────
 *
 * The two package.json-mediated specifier families that resolve INSIDE the
 * project rather than into node_modules — Node's `#alias` imports field and
 * the self-name reference (a bare specifier naming the nearest package.json's
 * own "name", resolved through its "exports"). 5.9.3's bundler resolution
 * answers both (probed: `#cjs` → ./index.cjs → index.cts by extension
 * substitution; `pkg/sub/x.js` through a `./sub/*` exports pattern →
 * ./src/x.ts), with the SAME condition set and pattern rules as the
 * node_modules exports lookup — so the machinery is shared. Two Node rules
 * carry over verbatim: only the specifier exactly "#" is invalid ("#/..."
 * resolves through "#/*"-style pattern keys — probed on Node v24.15.0,
 * which the ERR_INVALID_MODULE_SPECIFIER carve-out no longer covers), and
 * self-name resolution requires the nearest package.json to carry BOTH a
 * matching "name" and an "exports" field (no exports → no self-reference;
 * the walk stops at the nearest package.json either way). An imports-field
 * TARGET that is not "./"-relative is Node's PACKAGE_RESOLVE re-entry (an
 * alias may name another package — including the package's own self-name):
 * the project half of that re-entry resolves here; bare targets naming
 * real node_modules packages stay other resolvers' business. */

/** The nearest directory at or above `dir` holding a package.json, or
 * null. Node's LOOKUP_PACKAGE_SCOPE, minus the node_modules stop (callers
 * hand in project files only). */
function nearestPkgDir(dir: string): string | null {
  let d = dir;
  for (;;) {
    if (pkgJsonOf(d)) return d;
    const parent = dirname(d);
    if (parent === d) return null;
    d = parent;
  }
}

/** The nearest package.json FILE, whether or not its JSON parses. Runtime
 * module-format lookup must stop at a malformed nearest scope: Node reports
 * ERR_INVALID_PACKAGE_CONFIG there rather than inheriting a parent
 * package's `type`. The resolver's historical nearestPkgDir stays parseable-
 * package-only because its callers need a package OBJECT to inspect. */
function nearestPackageConfigDir(dir: string): string | null {
  let d = dir;
  for (;;) {
    if (trackedExists(join(d, "package.json"))) return d;
    const parent = dirname(d);
    if (parent === d) return null;
    d = parent;
  }
}

/** package.json "imports" lookup — the exports machinery over "#" keys
 * (exact keys, then '*' patterns, condition objects in key order). The
 * caller supplies its resolution world's conditions: TypeScript bundler
 * conditions for project code, or Node import/require conditions for the
 * embedded npm runtime graph. */
export function resolvePackageImports(
  imports: unknown,
  specifier: string,
  conditions: ReadonlySet<string>,
): string | null {
  if (!imports || typeof imports !== "object" || Array.isArray(imports)) return null;
  const map = imports as Record<string, unknown>;
  // Reuse the exports resolver by re-rooting the key space: "./" + the
  // specifier past "#" against keys with their "#" swapped for ".".
  const rekeyed: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(map)) {
    if (!k.startsWith("#")) continue;
    rekeyed["." + k.slice(1)] = v;
  }
  return resolveExports(rekeyed, "." + specifier.slice(1), conditions);
}

/** Absolute path of the nearest package.json at or above `fromFile`'s
 * directory — the package scope Node's imports-field refusals name
 * (ERR_PACKAGE_IMPORT_NOT_DEFINED carries it). Null outside any scope. */
export function nearestPkgJsonPath(fromFile: string): string | null {
  const dir = nearestPkgDir(dirname(resolve(fromFile)));
  return dir === null ? null : join(dir, "package.json");
}

/** The nearest package scope's "imports" field (undefined without one). */
export function nearestPackageImports(fromFile: string): unknown {
  const dir = nearestPkgDir(dirname(resolve(fromFile)));
  return dir === null ? undefined : pkgJsonOf(dir)?.imports;
}

/** The target the nearest package scope's "imports" field maps a '#'
 * specifier to under Node's ESM runtime conditions: a './' path inside the
 * package or another package's specifier. Null when no entry maps it. */
export function packageImportTarget(fromFile: string, specifier: string): string | null {
  const dir = nearestPkgDir(dirname(resolve(fromFile)));
  if (dir === null) return null;
  const imports = pkgJsonOf(dir)?.imports;
  if (!imports || typeof imports !== "object" || Array.isArray(imports)) return null;
  // The "imports" map matches like a subpath "exports" map keyed by '#'.
  const asExports = Object.fromEntries(
    Object.entries(imports).map(([key, value]) => ["." + key, value]),
  );
  return resolveExports(asExports, "." + specifier, RUNTIME_IMPORT_CONDITIONS);
}

/** The explicit module format of the nearest package scope. A package.json
 * without a recognized `type` keeps the file ambiguous, so callers may
 * apply Node's syntax detector; an explicit commonjs/module answer must win
 * over syntax detection for ordinary .js/.ts files. */
export function nearestPackageType(fromFile: string): "module" | "commonjs" | null {
  const dir = nearestPackageConfigDir(dirname(resolve(fromFile)));
  if (dir === null) return null;
  const type = pkgJsonOf(dir)?.type;
  return type === "module" || type === "commonjs" ? type : null;
}

/** The malformed nearest package scope Node would reject before loading
 * `fromFile`, or null when there is no package.json or it parses as an
 * object. Kept separate from nearestPackageType so an absent/typeless valid
 * package can still use syntax detection. */
export function nearestInvalidPackageJsonPath(fromFile: string): string | null {
  const dir = nearestPackageConfigDir(dirname(resolve(fromFile)));
  if (dir === null || pkgJsonOf(dir) !== null) return null;
  return join(dir, "package.json");
}

/** Resolves a PROJECT-INTERNAL package.json-mediated specifier from
 * `fromFile` — `#alias` (the imports field) or a self-name reference (the
 * nearest package.json's own name through its exports) — to an absolute
 * source path with the usual bundler extension substitution, or null.
 * Relative specifiers, real node_modules packages, and builtins are other
 * resolvers' business; callers try those first. */
export function resolveProjectImport(
  fromFile: string,
  specifier: string,
  kind: "import" | "require" = "import",
): string | null {
  // --provenance-sources (flag-gated; the registry is empty otherwise): a
  // registered bare specifier answers its attested SOURCE entry — the one
  // chokepoint that makes preflight's user-module edges, the module
  // order, and the CJS link check all agree the package compiles as

  const provenance = provenanceEntryFor(specifier);
  if (provenance !== null) return normalizeResolvedPath(provenance);
  const viaPaths = resolveViaProjectPaths(specifier);
  if (viaPaths !== null) return normalizeResolvedPath(viaPaths);
  // A package scriptc implements itself (package-shims.ts): the installed
  // version's shim module compiles in the package's place.
  const shim = packageShimFor(fromFile, specifier);
  if (shim !== null) return normalizeResolvedPath(shim);
  const pkgDir = nearestPkgDir(dirname(resolve(fromFile)));
  if (pkgDir === null) return null;
  const pkg = pkgJsonOf(pkgDir);
  if (!pkg || specifier === "#") return null;
  const privateImport = specifier.startsWith("#");
  const name = privateImport ? "" : packageNameOfSpecifier(specifier);
  if (!privateImport && (!name || name !== pkg.name || pkg.exports === undefined)) return null;

  // Self-references and private imports in a static package see the same
  // runtime manifest and edge conditions as a bare import of that package.
  const npmStatic = npmStaticPackageOfPath(resolve(fromFile)) !== null;
  const manifest = npmStatic ? staticRuntimeManifest(pkg, pkgDir) : pkg;
  const conditions = npmStatic ? staticConditions(kind) : EXPORT_CONDITIONS;
  const target = privateImport
    ? resolvePackageImports(manifest.imports, specifier, conditions)
    : resolveExports(manifest.exports, "." + specifier.slice(name.length), conditions);
  if (target === null) return null;
  // A private import may redirect to the same package by name.
  if (privateImport && !target.startsWith("./") && !target.startsWith("#")) {
    return resolveProjectImport(join(pkgDir, "package.json"), target, kind);
  }
  if (npmStatic) {
    if (!target.startsWith("./")) return null;
    return normalizeResolvedAnswer(loadTargetInPass(pkgDir, target, "js", true));
  }
  const path = join(pkgDir, target);
  // A target spelling `./x.mjs` beside `x.d.mts` answers the declaration:
  // bundler resolution substitutes .mjs -> .mts -> .d.mts. Node loads the
  // .mjs, so project code takes the declaration's runtime sibling (the
  // same rule relative imports and tsconfig paths apply), while a
  // third-party declaration keeps its types-only answer.
  const answer = normalizeResolvedAnswer(loadAsFile(path) ?? (isFile(path) ? path : null));
  return answer === null ? null : (projectDtsRuntimeSibling(answer) ?? answer);
}

/** The one resolver entry point for source modules that compile into the
 * current program. Relative paths, tsconfig aliases, package imports, package
 * self-references, provenance entries, and TypeScript-entry workspace
 * packages all meet here; builtins and JavaScript npm packages deliberately
 * answer null for their dedicated callers. */
export function resolveProjectModule(
  fromFile: string,
  specifier: string,
  kind: "import" | "require" = "import",
): string | null {
  if (isRelativeSpecifier(specifier) || isAbsolute(specifier)) {
    // A bundled copy's forwarder (a virtual declaration module) answers
    // the shim it forwards to.
    const forwarder = join(dirname(resolve(fromFile)), `${specifier}.d.ts`);
    const forwarded = throughBundledShimForwarder(forwarder);
    if (forwarded !== forwarder) return forwarded;
    return resolveRelativeModule(fromFile, specifier);
  }
  if (specifier.startsWith("node:")) return null;
  return (
    resolveProjectImport(fromFile, specifier, kind) ??
    resolveWorkspaceSourceModule(fromFile, specifier)?.typesFile ??
    null
  );
}

/* 5.9.3 with allowJs resolves node_modules in TWO FULL PASSES (probed): the
 * whole node_modules walk-up first admits only TypeScript/declaration
 * answers (a .js exports target or main maps to its .ts/.d.ts twins, JS
 * itself never matches, @types included), and only when that entire walk
 * fails does a second identical walk run admitting the JavaScript files
 * themselves. An untyped package with an @types twin therefore answers the
 * @types files; an untyped package without one answers its own .js. */
type ResolutionPass = "types" | "source" | "js";

function extensionsFor(pass: ResolutionPass, flavor: "plain" | "x" | "m" | "c"): string[] {
  if (pass === "types") {
    switch (flavor) {
      case "m":
        return [".mts", ".d.mts"];
      case "c":
        return [".cts", ".d.cts"];
      case "x":
        return [".tsx", ".ts", ".d.ts"];
      default:
        return [".ts", ".tsx", ".d.ts"];
    }
  }
  if (pass === "source") {
    switch (flavor) {
      case "m":
        return [".mts"];
      case "c":
        return [".cts"];
      case "x":
        return [".tsx", ".ts"];
      default:
        return [".ts", ".tsx"];
    }
  }
  switch (flavor) {
    case "m":
      return [".mjs"];
    case "c":
      return [".cjs"];
    case "x":
      return [".jsx", ".js"];
    default:
      return [".js", ".jsx"];
  }
}

/** File resolution of an exports-map target (or types/typings/main field)
 * inside node_modules, for one pass: recognized-extension substitution,
 * extension addition, then directory index. */
function loadTargetInPass(
  pkgDir: string,
  target: string,
  pass: ResolutionPass,
  runtimeOnly = false,
): string | null {
  const path = join(pkgDir, target);
  if (pass === "types") {
    if (/\.(d\.ts|d\.mts|d\.cts|ts|tsx|mts|cts)$/.test(path) && isFile(path)) return path;
  } else if (pass === "source") {
    if (/\.(ts|tsx|mts|cts)$/.test(path) && !/\.d\.(ts|mts|cts)$/.test(path) && isFile(path))
      return path;
  } else if (/\.(js|jsx|mjs|cjs)$/.test(path) && isFile(path)) {
    return path;
  }
  // A required JSON document is data, not JavaScript: Node reads it in every
  // module system, so the runtime pass answers it too (mime-db's db.json, a
  // package's own package.json).
  if (pass === "js" && path.endsWith(".json") && isFile(path)) return path;
  const sub = (ext: string, flavor: "plain" | "x" | "m" | "c"): string | null => {
    const stem = path.slice(0, -ext.length);
    for (const r of extensionsFor(pass, flavor)) {
      if (isFile(stem + r)) return stem + r;
    }
    return null;
  };
  if (path.endsWith(".mjs")) return sub(".mjs", "m");
  if (path.endsWith(".cjs")) return sub(".cjs", "c");
  if (path.endsWith(".js")) return sub(".js", "plain");
  if (path.endsWith(".jsx")) return sub(".jsx", "x");
  // No/unknown extension: extension addition, then a directory — a NESTED
  // package.json's types/typings/main first (probed: 5.9.3 resolves
  // "@restart/hooks/useMergedRefs" through the subdirectory's own
  // package.json, "module" ignored), then the index files.
  for (const ext of extensionsFor(pass, "plain")) {
    if (isFile(path + ext)) return path + ext;
  }
  if (isDirectory(path)) {
    const nested = pkgJsonOf(path);
    if (nested) {
      const fields = runtimeOnly ? [nested.main] : [nested.types, nested.typings, nested.main];
      for (const field of fields) {
        if (typeof field === "string" && field !== "") {
          const via = loadTargetInPass(path, field, pass, runtimeOnly);
          if (via) return via;
        }
      }
    }
    for (const ext of extensionsFor(pass, "plain")) {
      const idx = join(path, "index" + ext);
      if (isFile(idx)) return idx;
    }
  }
  return null;
}

/** node_modules file-or-directory resolution for a package-internal path (a
 * subpath without exports, the root lookup), for one pass. */
function loadPathInPass(
  pkgDir: string,
  rel: string,
  pass: ResolutionPass,
  runtimeOnly = false,
): string | null {
  const base = rel === "." ? pkgDir : join(pkgDir, rel);
  if (rel !== ".") {
    const viaFile = loadTargetInPass(pkgDir, rel, pass, runtimeOnly);
    if (viaFile) return viaFile;
    return null;
  }
  if (!isDirectory(base)) return null;
  const pkg = pkgJsonOf(base);
  if (pkg) {
    if (!runtimeOnly) {
      for (const field of [pkg.types, pkg.typings]) {
        if (typeof field === "string" && field !== "") {
          const viaTypes = loadTargetInPass(base, field, pass, runtimeOnly);
          if (viaTypes) return viaTypes;
        }
      }
    }
    if (typeof pkg.main === "string" && pkg.main !== "") {
      const viaMain = loadTargetInPass(base, pkg.main, pass, runtimeOnly);
      if (viaMain) return viaMain;
    }
  }
  for (const ext of extensionsFor(pass, "plain")) {
    const idx = join(base, "index" + ext);
    if (isFile(idx)) return idx;
  }
  return null;
}

export interface BareResolution {
  /** The resolved types file, realpath'd (5.9.3 resolves node_modules
   * symlinks — pnpm stores — and answers the real location). */
  typesFile: string;
  /** package.json "name" when present (5.9.3's packageId.name), else the
   * specifier's package prefix. For @types answers this is the @types
   * package's own name ("@types/foo"). */
  packageName: string;
  /** package.json "version" (packageId is only formed when it exists). */
  version?: string;
  /** Set when the node_modules package directory is a SYMLINK whose real
   * location lies outside every node_modules — a workspace-linked package
   * (pnpm/npm/yarn/bun workspaces all install internal packages this way):
   * the realpath of the package directory. The resolved typesFile then
   * carries no node_modules segment, and callers must not read that as
   * "not an npm package". */
  workspaceDir?: string;
}

/** The DefinitelyTyped name mangling: "@scope/pkg" → "scope__pkg". */
function mangleScopedName(name: string): string {
  return name.startsWith("@") ? name.slice(1).replace("/", "__") : name;
}

function packageAnswer(pkgDir: string, fallbackName: string, typesFile: string): BareResolution {
  const pkg = pkgJsonOf(pkgDir);
  const name = typeof pkg?.name === "string" && pkg.name !== "" ? pkg.name : fallbackName;
  const version = typeof pkg?.version === "string" ? pkg.version : undefined;
  return {
    typesFile: realpathOr(typesFile),
    packageName: version !== undefined ? name : fallbackName,
    ...(version !== undefined ? { version } : {}),
  };
}

/** Resolves a BARE import specifier to its npm TYPES file the way 5.9.3's
 * ts.resolveModuleName does under scriptc's options (bundler, types-only in
 * node_modules), walking node_modules directories up from the importing
 * file. Null when nothing resolves. */
export function resolveBareModule(
  fromFile: string,
  specifier: string,
  /** "js-only" forces --npm-static's runtime-JS resolution regardless of
   * the active set (the auto-detection probe); "types-only" forces the
   * unshadowed declaration pass for overload-overlay discovery;
   * "runtime-js" and "runtime-source" probe Node's import-condition entry
   * by executable file kind; "by-path" is the declaration pass over a
   * package's files by path, never through its exports map
   * (resolveTypesAsProject); default follows the active set. */
  mode?: "js-only" | "types-only" | "runtime-js" | "runtime-source" | "by-path",
  /** Select the actual module edge when compiling an opted-in package. */
  resolutionKind: "import" | "require" = "import",
): BareResolution | null {
  const pkgName = packageNameOfSpecifier(specifier);
  const rest = specifier.slice(pkgName.length).replace(/^\//, "");
  const subpath = rest === "" ? "." : `./${rest}`;
  // An opted-in --npm-static package resolves to its RUNTIME JS: the js
  // pass only, the "types" export condition dropped, the @types mangling
  // never consulted — mirroring the shadowed world the tsgo host serves.
  const runtimeImport = mode === "runtime-js" || mode === "runtime-source";
  const byPath = mode === "by-path";
  const optedIn =
    mode !== "js-only" &&
    !runtimeImport &&
    !byPath &&
    (isNpmStaticPackage(pkgName) ||
      (npmStaticActive() && isNpmStaticPackage(aliasedPackageOf(fromFile, pkgName))));
  const npmStatic = mode === "js-only" || (mode !== "types-only" && optedIn);
  const conditions = runtimeImport
    ? RUNTIME_IMPORT_CONDITIONS
    : npmStatic
      ? staticConditions(resolutionKind)
      : optedIn
        ? DEFAULT_EXPORT_CONDITIONS
        : EXPORT_CONDITIONS;
  const runtimeOnly = runtimeImport || npmStatic;

  const inPackage = (
    nmPkgDir: string,
    name: string,
    pass: ResolutionPass,
  ): BareResolution | null => {
    // A workspace link: the answer's realpath escaped node_modules, so the
    // package directory is a symlink into the project. Stamp the realpath'd
    // package root so callers can classify (and register) the package.
    // Workspace trees that COPY instead of symlink leave the answer inside
    // node_modules — the workspace ROOT's "workspaces" globs still declare
    // the member, so a name match stamps the declared member directory and
    // both install shapes classify identically.
    const withWorkspace = (r: BareResolution | null): BareResolution | null => {
      if (r === null) return r;
      if (!isNodeModulesPath(r.typesFile)) {
        const realDir = realpathOr(nmPkgDir);
        if (!isNodeModulesPath(realDir)) return { ...r, workspaceDir: realDir };
      }
      const normDir = nmPkgDir.split("\\").join("/");
      const nmIdx = normDir.lastIndexOf("/node_modules/");
      const root = nmIdx > 0 ? nmPkgDir.slice(0, nmIdx) : null;
      const member = root !== null ? workspaceMemberDirOf(root, r.packageName) : null;
      // A member directory inside SOME node_modules (a published tree
      // copied under an installed package) is plain npm surface, not the
      // program author's own workspace code.
      return member !== null && !isNodeModulesPath(member) ? { ...r, workspaceDir: member } : r;
    };
    const rawPkg = pkgJsonOf(nmPkgDir);
    const pkg = npmStatic && rawPkg !== null ? staticRuntimeManifest(rawPkg, nmPkgDir) : rawPkg;
    if (pkg?.exports !== undefined && !byPath) {
      const target = resolveExports(pkg.exports, subpath, conditions);
      if (target !== null) {
        const file = loadTargetInPass(nmPkgDir, target, pass, runtimeOnly);
        if (file) return withWorkspace(packageAnswer(nmPkgDir, name, file));
      }
      return null;
    }
    const file = loadPathInPass(nmPkgDir, subpath === "." ? "." : `./${rest}`, pass, runtimeOnly);
    if (!file) return null;
    // A SUBPATH answered through a nested package.json (the
    // @restart/hooks/useMergedRefs shape): 5.9.3 forms the packageId from
    // THAT package.json — its (usually absent) version, not the root's.
    const subDir = subpath === "." ? null : join(nmPkgDir, rest);
    const answerDir =
      subDir !== null && isDirectory(subDir) && pkgJsonOf(subDir) ? subDir : nmPkgDir;
    return withWorkspace(packageAnswer(answerDir, name, file));
  };

  const passOnce = (pass: ResolutionPass, from = fromFile): BareResolution | null => {
    for (let dir = dirname(resolve(from)); ;) {
      const nm = join(dir, "node_modules");
      if (isDirectory(nm)) {
        // 1. The package directory.
        const viaPkg = inPackage(join(nm, pkgName), pkgName, pass);
        if (viaPkg) return viaPkg;
        // 2. The specifier as a bare FILE under node_modules. A package
        // with an exports map answers for all of its directory: the map
        // refused the subpath above, and 5.9.3 looks no further there
        // ("There are types at …, but this result could not be resolved
        // when respecting package.json exports").
        if (byPath || rest === "" || pkgJsonOf(join(nm, pkgName))?.exports === undefined) {
          for (const ext of extensionsFor(pass, "plain")) {
            const asFile = join(nm, specifier + ext);
            if (isFile(asFile)) {
              return { typesFile: realpathOr(asFile), packageName: pkgName };
            }
          }
        }
        // 3. The mangled @types package (declaration pass only).
        if (pass === "types" && !npmStatic) {
          const typesPkgName = `@types/${mangleScopedName(pkgName)}`;
          const viaTypes = inPackage(join(nm, typesPkgName), typesPkgName, pass);
          if (viaTypes) return viaTypes;
        }
      }
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  };

  const resolveFrom = (from: string): BareResolution | null => {
    if (mode === "types-only" || byPath) {
      const types = passOnce("types", from);
      if (types !== null || byPath) return types;
      // A package whose exports map names no types condition answers the
      // types pass with nothing; its runtime file is what the declarations
      // BESIDE it type, so the types-only query falls through to that file
      // only when a same-stem declaration exists (withSiblingTypes below
      // takes it). Any other package keeps the types pass's refusal.
      const js = passOnce("js", from);
      return js !== null && siblingDeclarationFor(js.typesFile) !== null ? js : null;
    }
    if (mode === "runtime-source") return passOnce("source", from);
    if (mode === "runtime-js") return passOnce("js", from);
    return npmStatic ? passOnce("js", from) : (passOnce("types", from) ?? passOnce("js", from));
  };
  const answer = resolveFrom(fromFile);
  if (answer !== null) {
    // The sibling declaration is a TYPES answer. A default-mode query for an
    // opted-in (--npm-static) package answers its runtime JavaScript, which
    // the program compiles: that answer is never rewritten to a declaration,
    // or the runtime entry never joins the compiled program.
    const takesTypes =
      mode !== "js-only" && !runtimeImport && !byPath && !(npmStatic && mode === undefined);
    return takesTypes ? withSiblingTypes(answer) : answer;
  }
  // --provenance-sources: a mapped source lives inside its attested source
  // tree, which has no installed node_modules. The published packages it
  // imports are the APP's installs — the realm the declaration mapping
  // reads — so a lookup the fetched tree cannot answer retries from the
  // app's entry. Only the specifiers recorded as published imports of a
  // mapped source take this path.
  const realm = provenanceRealmEntry();
  if (realm === null || !provenanceStrictLane()) return null;
  if (!provenancePublishedSpecifier(specifier)) return null;
  if (!isProvenanceSourceFile(fromFile)) return null;
  return resolveFrom(realm);
}

/** A package whose "exports" map has no "types" condition answers a
 * types-first query with its runtime file (index.mjs); the declarations it
 * ships live beside it (index.d.ts at the same stem), which is where
 * TypeScript's own declaration lookup looks for a resolved JS file. Only a
 * same-stem sibling is taken, so a package without declarations keeps its
 * refusal. */
/** The declaration beside a runtime file (`index.mjs` -> `index.d.ts`), or
 * null when the package ships none at that stem. */
function siblingDeclarationFor(runtimeFile: string): string | null {
  if (/\.d\.(ts|mts|cts)$/.test(runtimeFile)) return null;
  const stem = runtimeFile.replace(/\.(mjs|cjs|js|tsx?|mts|cts)$/, "");
  if (stem === runtimeFile) return null;
  for (const ext of [".d.ts", ".d.mts", ".d.cts"]) {
    const candidate = stem + ext;
    if (isFile(candidate)) return normalizeResolvedPath(candidate);
  }
  return null;
}

function withSiblingTypes(r: BareResolution): BareResolution {
  const sibling = siblingDeclarationFor(r.typesFile);
  return sibling !== null ? { ...r, typesFile: sibling } : r;
}

/** A name under one of a project's `typeRoots`. tsc resolves the name under
 * a configured root as a file or a directory, as it does a module: the
 * declaration file `<root>/<name>.d.ts` first, then the package directory's
 * `types`/`typings` file, then its index.d.ts. */
export function resolveInTypeRoots(typeRoots: readonly string[], name: string): string | null {
  for (const root of typeRoots) {
    const base = resolve(root, name);
    if (isFile(`${base}.d.ts`)) return normalizeResolvedPath(`${base}.d.ts`);
    if (!isDirectory(base)) continue;
    const pkg = pkgJsonOf(base);
    for (const field of [pkg?.types, pkg?.typings]) {
      if (typeof field === "string" && field !== "" && isFile(resolve(base, field)))
        return normalizeResolvedPath(resolve(base, field));
    }
    if (isFile(resolve(base, "index.d.ts")))
      return normalizeResolvedPath(resolve(base, "index.d.ts"));
  }
  return null;
}

/** The two settings of a project's tsconfig that give a module specifier
 * declarations scriptc's own resolution does not find. */
export interface ProjectTypeResolution {
  /** `typeRoots`, absolute. tsc looks a module up under them when no
   * node_modules directory holds declarations for it. */
  typeRoots: readonly string[];
  /** `moduleResolution: node10`: tsc reads a package's files by path and
   * never its `exports` map (`pkg/lib/feature.mjs` is that file's declaration
   * twin, `pkg` its `types`, `typings` or `main` file). */
  byPath: boolean;
}

/** The declaration file the project's own tsc resolves a bare specifier to
 * where scriptc's resolution finds no declarations: by path in a package's
 * directory for a node10 project, then under the project's type roots (tsc's
 * order). Null when scriptc's resolution answers with declarations, and
 * when the project's settings find none either.
 *
 * A project that compiles under node10 names files a package's `exports`
 * map does not list, most often from its own declaration of a subpath the
 * map does list: `declare module "pkg/feature" { export * from
 * "pkg/lib/feature.mjs"; }`. The type checker resolves as a bundler does and
 * has no node10 mode, so the caller hands it the answer (typesAsProject7,
 * `paths`).
 *
 * `erased` says that only the type checker reads the specifier: it stands
 * in a declaration file or in an import Node erases. Node resolves every
 * other specifier at run time, with the map: where it finds nothing to
 * load, the import stays unresolved here too, and preflight reports Node's
 * refusal. */
export function resolveTypesAsProject(
  fromFile: string,
  specifier: string,
  project: ProjectTypeResolution,
  erased: boolean,
): string | null {
  if (isRelativeSpecifier(specifier) || isAbsolute(specifier)) return null;
  // `#` names the importing package's own `imports`, `:` a URL scheme, and
  // `*` would be a pattern in the `paths` entry the answer becomes.
  if (specifier.startsWith("#") || specifier.includes(":") || specifier.includes("*")) return null;
  if (resolveProjectModule(fromFile, specifier) !== null) return null;
  if (resolveBareModule(fromFile, specifier, "types-only") !== null) return null;
  if (!erased && resolveBareModule(fromFile, specifier) === null) return null;
  if (project.byPath) {
    const byPath = resolveBareModule(fromFile, specifier, "by-path");
    if (byPath !== null) return byPath.typesFile;
  }
  return resolveInTypeRoots(project.typeRoots, specifier);
}

/** The questions resolveTypesAsProject answered in an earlier load of this
 * compile, by tsconfig and specifier. A build loads the same program many
 * times (once per candidate set of compiled packages, then once per island
 * round), and the checker must be given the answers when a program is
 * created: a load that learns them only from its first program creates a
 * second one. Each later load asks the remembered questions again before
 * it creates its first program, so its inputs are probed and recorded as in
 * the first load, and an answer that no longer holds is dropped. */
const answeredProjectTypes = new Map<string, Map<string, { fromFile: string; erased: boolean }>>();

/** Records that `specifier`, asked from `fromFile`, had an answer. */
export function rememberProjectTypes(
  configFile: string,
  specifier: string,
  fromFile: string,
  erased: boolean,
): void {
  let questions = answeredProjectTypes.get(configFile);
  if (questions === undefined) {
    questions = new Map();
    answeredProjectTypes.set(configFile, questions);
  }
  if (!questions.has(specifier)) questions.set(specifier, { fromFile, erased });
}

/** The remembered questions asked again: each specifier that still has an
 * answer, with the file it names, in the order first answered. */
export function rememberedProjectTypes(
  configFile: string,
  project: ProjectTypeResolution,
): Map<string, string> {
  const answers = new Map<string, string>();
  const questions = answeredProjectTypes.get(configFile);
  if (questions === undefined) return answers;
  for (const [specifier, question] of questions) {
    const file = resolveTypesAsProject(question.fromFile, specifier, project, question.erased);
    if (file !== null) answers.set(specifier, file);
  }
  return answers;
}

/** The package an npm alias directory installs (`"x-updated":
 * "npm:x@6.3.0"` puts package x under node_modules/x-updated): the name
 * the nearest node_modules/<dirName>/package.json declares when it
 * differs from the directory name, else null. */
function aliasedPackageOf(fromFile: string, dirName: string): string | null {
  for (let dir = dirname(resolve(fromFile)); ;) {
    const pkgDir = join(dir, "node_modules", dirName);
    if (isDirectory(pkgDir)) {
      const name = pkgJsonOf(pkgDir)?.name;
      return typeof name === "string" && name !== dirName ? name : null;
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function resolveWorkspaceSourceModule(
  fromFile: string,
  specifier: string,
): BareResolution | null {
  if (
    isRelativeSpecifier(specifier) ||
    isAbsolute(specifier) ||
    specifier.startsWith("node:") ||
    specifier.startsWith("#")
  ) {
    return null;
  }
  // A workspace package the project marks never loaded (package-shims.ts)
  // resolves like a missing one.
  if (isUnloadedPackage(specifier)) return null;
  const source = resolveBareModule(fromFile, specifier, "runtime-source");
  // A source package's plain-JavaScript module, named by its exports, is a
  // program module like the package's TypeScript (isSourcePackagePath).
  if (source === null) {
    const js = resolveBareModule(fromFile, specifier, "runtime-js");
    return js?.workspaceDir !== undefined &&
      isJsRuntimeFileName(js.typesFile) &&
      isSourcePackageDir(js.workspaceDir)
      ? js
      : null;
  }
  if (
    source.workspaceDir === undefined ||
    !/\.(?:ts|tsx|mts|cts)$/.test(source.typesFile) ||
    /\.d\.(?:ts|mts|cts)$/.test(source.typesFile)
  ) {
    return null;
  }
  // A source package's TypeScript is its implementation even where it also
  // ships the JavaScript compiled from it: the mark names the sources.
  if (isSourcePackageDir(source.workspaceDir)) return source;
  return resolveBareModule(fromFile, specifier, "runtime-js") === null ? source : null;
}

function isJsRuntimeFileName(path: string): boolean {
  return /\.(?:js|jsx|mjs|cjs)$/.test(path);
}

/** Resolves a `/// <reference types="name" />`-style TYPE DIRECTIVE the way
 * ts.resolveTypeReferenceDirective does with typeRoots emptied (the
 * secondary lookup only): walking up from the anchor file, per directory
 * node_modules/<name> then node_modules/@types/<name>, each via package.json
 * types/typings then index.d.ts. Returns the realpath'd file or null. */
export function resolveTypeDirective(name: string, fromFile: string): string | null {
  const tryPkg = (base: string): string | null => {
    const pkg = pkgJsonOf(base);
    for (const field of [pkg?.types, pkg?.typings]) {
      if (typeof field === "string" && field !== "") {
        const target = join(base, field);
        if (isFile(target)) return target;
      }
    }
    const asFile = base + ".d.ts";
    if (isFile(asFile)) return asFile;
    const idx = join(base, "index.d.ts");
    return isFile(idx) ? idx : null;
  };
  for (let dir = dirname(resolve(fromFile)); ;) {
    const nm = join(dir, "node_modules");
    if (isDirectory(nm)) {
      const viaSelf = tryPkg(join(nm, name));
      if (viaSelf) return realpathOr(viaSelf);
      const viaTypes = tryPkg(join(nm, "@types", mangleScopedName(name)));
      if (viaTypes) return realpathOr(viaTypes);
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Resolver metadata and the active project realm are shared within one
 * compile, never across compiles in a long-lived process. */
export function clearResolveCaches(): void {
  clearPackageShimCaches();
  packageImportTwins.clear();
  pkgJsonCache.clear();
  workspaceMembersCache.clear();
  projectRealmPkgJson = null;
  projectRealmSet = false;
  projectPathMappings = null;
  setProjectCustomConditions(undefined);
  answeredProjectTypes.clear();
}

/** True when `path` is under a node_modules directory (the
 * isExternalLibraryImport test 5.9.3 answers on resolutions) and not in a
 * source package (isSourcePackagePath): a source package's files are
 * program sources wherever the package is installed, exactly like a
 * workspace package linked from outside node_modules. */
export function isNodeModulesPath(path: string): boolean {
  if (!isAbsolute(path)) return false;
  const parts = normalizeResolvedPath(path).split("/");
  return parts.includes("node_modules") && !isSourcePackageParts(parts);
}

/** True when `path` lies in an installed package whose own package.json
 * declares `"scriptc": { "source": true }`: the package ships TypeScript
 * meant to compile as part of the program that imports it, so scriptc
 * checks and lowers its files like the project's own, with types from its
 * `.ts` files. The package is the one under the last node_modules segment,
 * so a dependency installed inside a source package answers for itself. */
export function isSourcePackagePath(path: string): boolean {
  return isAbsolute(path) && isSourcePackageParts(normalizeResolvedPath(path).split("/"));
}

function isSourcePackageParts(parts: readonly string[]): boolean {
  const i = parts.lastIndexOf("node_modules");
  if (i < 0) return false;
  const first = parts[i + 1];
  if (first === undefined || first === "" || first.startsWith(".")) return false;
  const depth = first.startsWith("@") ? 2 : 1;
  if (depth === 2 && (parts[i + 2] === undefined || parts[i + 2] === "")) return false;
  return isSourcePackageDir(parts.slice(0, i + 1 + depth).join("/"));
}

/** Whether the package `name` that Node's resolution reaches from
 * `fromFile` (node_modules walked upward) declares itself a source package.
 * Such a package compiles from its TypeScript source, so naming it in
 * --npm-static selects nothing. */
export function isInstalledSourcePackage(fromFile: string, name: string): boolean {
  for (let dir = dirname(resolve(fromFile)); ;) {
    const pkgDir = join(dir, "node_modules", name);
    if (isDirectory(pkgDir)) return isSourcePackageDir(realpathOr(pkgDir));
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

/** Whether the package directory's package.json declares itself a source
 * package. Only the literal `true` opts in. */
export function isSourcePackageDir(dir: string): boolean {
  const scriptc = pkgJsonOf(dir)?.scriptc;
  return (
    typeof scriptc === "object" &&
    scriptc !== null &&
    (scriptc as { source?: unknown }).source === true
  );
}

/** True when `path` is an installed package's file: under a node_modules
 * directory and not a file scriptc itself ships. The shipped declarations
 * (the ambient files and the node-fallback modules) and the package shims
 * are compiler-owned program code wherever scriptc is installed, so an
 * install under a project's node_modules must not make them read as a
 * package's code (program.ts's preflight walk, decl-origin.ts's package
 * attribution, the npm scans). */
export function isInstalledPackagePath(path: string): boolean {
  return isNodeModulesPath(path) && compilerOwnedFileName(path) === null;
}
