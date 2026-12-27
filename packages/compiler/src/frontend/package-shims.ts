/** Package shims: npm packages that compile from an implementation module
 * shipped with scriptc instead of from their own published JavaScript, and
 * packages a project marks as never loaded.
 *
 * Two kinds of entries:
 *
 * - implementation: a built-in TypeScript module per supported major version
 *   (packages/compiler/shims/<name>/v<major>.ts). The importing package's
 *   INSTALLED version selects the entry, so a program with undici 5.x in one
 *   workspace package and 7.x in another compiles both, each against its own
 *   version's behavior. A package that is not installed, or whose major
 *   version has no entry, is not shimmed and resolves exactly as before.
 *
 *   The module edge goes through resolveProjectImport (preflight, module
 *   order, the CommonJS link) and resolveNpmImport7 / the pipeline's npm-edge
 *   walk skip the package. The checker sees the same module through the fs
 *   shadow: the installed package's types entry (index.d.ts) reads as a
 *   re-export of the shim, so types resolve per importer like the real
 *   package's declarations (tsconfig `paths` would map every importer to one
 *   file). The entry also serves the installed declarations' types only,
 *   through a copy of the entry beside it (`index.scriptc-installed.d.ts`): a
 *   name only the installed package declares still resolves behind an erased
 *   `import type` (#5478). The shim's exports come first, so a name both
 *   declare keeps the shim's type — the implementation the program runs — and
 *   using an export the shim does not implement as a value stays a
 *   compile-time error. A package that augments itself (`declare module
 *   "hot-shots"` in its own types) is served with that block unwrapped, so its
 *   declarations stay the copy's and never merge into the shim.
 *
 * - unloaded: a package the project declares never loaded
 *   (`"scriptc": { "packages": { "encoding": "unloaded" } }` in the entry's
 *   package.json). `require()` of it throws Node's MODULE_NOT_FOUND exactly
 *   as when the package is not installed, so the optional-dependency pattern
 *   `try { require("encoding") } catch {}` takes its absent branch, and the
 *   package never joins the program.
 *
 * - builtin alias: a polyfill package whose module IS a Node builtin on
 *   Node 24 at its installed major version (builtin-package-aliases.ts).
 *   A require of it compiles as the builtin expression at the require's
 *   position (npm-static-builtin-aliases.ts), so the package never joins
 *   the program.
 *
 * A configured stand-in (for example a no-op tracer for dd-trace) is an
 * implementation entry whose module the project supplies. Today a tsconfig
 * `paths` mapping already does that: resolveProjectImport honors project
 * paths for module edges and the checker uses the same map. A config
 * spelling (`"dd-trace": "./native-shims/dd-trace.ts"`) would add the path
 * as a project-owned implementation entry here.
 */
import { basename, dirname, join, resolve } from "node:path";
import { packageShimRoot, tsgoPath } from "./dts-paths.js";
import { trackedDirectoryExists, trackedReadFile, trackedRealpath } from "./input-tracker.js";
import { readProjectConfig } from "../project-config.js";
import { packageNameOfSpecifier } from "./workspace-registry.js";
import {
  BUILTIN_ALIAS_PACKAGES,
  builtinAliasOf,
  type BuiltinAlias,
} from "./builtin-package-aliases.js";

interface ImplementationShim {
  /** npm package name. */
  name: string;
  /** Supported major versions and their entry modules, relative to the
   * shim root. */
  versions: ReadonlyMap<number, string>;
  /** Major versions without an entry module that `--npm-static` compiles
   * from the package's own published JavaScript. An installed version that
   * is in neither list stays out of the program. */
  sourceVersions?: ReadonlySet<number>;
  /** The entry has a default export (a CommonJS package's whole export
   * object, which a default import reads). */
  defaultExport?: boolean;
  /** The package's main file in every supported version: a bundler's copy
   * of it (a __commonJS chunk whose key names the package, its version
   * and this file) is the package itself. */
  mainFile: string;
  /** The package's declaration entry relative to its directory, when it
   * is not `index.d.ts` (a `.d.mts` or `.d.cts` entry included). */
  typesFile?: string;
  /** An alternative entry for this installation (relative to the shim
   * root), or undefined for the version's own entry. */
  variant?: (pkgDir: string) => string | undefined;
  /** Every variant entry, for the guard test that compiles each one. */
  variants?: readonly string[];
  /** Exported subpaths with their own built-in implementation. */
  subpaths?: readonly ImplementationSubpathShim[];
}

/** A package subpath (`<name>/<subpath>`) that compiles from its own shim
 * module, while the package's main entry keeps the shim above. */
interface ImplementationSubpathShim {
  /** The subpath after the package name, without the leading slash. */
  subpath: string;
  /** The package's declaration entries for the subpath, relative to its
   * directory: the import and require conditions when both exist. */
  typesFiles: readonly string[];
  /** Supported major versions and their shim modules, relative to the shim
   * root. */
  versions: ReadonlyMap<number, string>;
}

const IMPLEMENTATION_SHIMS: ReadonlyMap<string, ImplementationShim> = new Map<
  string,
  ImplementationShim
>([
  [
    "fs-extra",
    {
      name: "fs-extra",
      defaultExport: true,
      mainFile: "lib/index.js",
      versions: new Map([
        [8, "fs-extra/index.ts"],
        [9, "fs-extra/index.ts"],
        [10, "fs-extra/index.ts"],
        [11, "fs-extra/index.ts"],
      ]),
    },
  ],
  [
    "chalk",
    {
      name: "chalk",
      defaultExport: true,
      mainFile: "source/index.js",
      typesFile: "source/index.d.ts",
      versions: new Map([
        [5, "chalk/v5.ts"],
        [6, "chalk/v6.ts"],
      ]),
      sourceVersions: new Set([4]),
    },
  ],
  [
    "hot-shots",
    {
      name: "hot-shots",
      defaultExport: true,
      mainFile: "index.js",
      typesFile: "types.d.ts",
      versions: new Map([[8, "hot-shots/v8.ts"]]),
      // hot-shots' uds protocol loads the optional unix-dgram addon: where
      // it is installed, the entry with the native Unix datagram transport.
      variant: (pkgDir: string) =>
        installedPackageDir(join(pkgDir, "index.js"), "unix-dgram") === null
          ? undefined
          : "hot-shots/v8-unix-dgram.ts",
      variants: ["hot-shots/v8-unix-dgram.ts"],
    },
  ],
  [
    "@hono/node-server",
    {
      name: "@hono/node-server",
      mainFile: "dist/index.mjs",
      typesFile: "dist/index.d.mts",
      versions: new Map([[2, "hono-node-server/v2.ts"]]),
      subpaths: [
        {
          subpath: "serve-static",
          typesFiles: ["dist/serve-static.d.mts", "dist/serve-static.d.cts"],
          versions: new Map([[2, "hono-node-server/serve-static.ts"]]),
        },
      ],
    },
  ],
  [
    "undici",
    {
      name: "undici",
      mainFile: "index.js",
      versions: new Map([
        [5, "undici/v5.ts"],
        [7, "undici/v7.ts"],
        [8, "undici/v8.ts"],
      ]),
    },
  ],
]);

/** The shim module that stands in for a bundled copy of a package's main
 * file (a __commonJS chunk keyed `…/<name>@<version>/…/<name>/<file>`), or
 * null when the package, version or file is not one the registry serves. */
export function packageShimForBundledFile(
  name: string,
  version: string,
  file: string,
): string | null {
  const shim = IMPLEMENTATION_SHIMS.get(name);
  if (shim === undefined || file.replace(/^\.\//, "") !== shim.mainFile) return null;
  const major = Number(/^(\d+)\./.exec(version)?.[1] ?? NaN);
  const entry = shim.versions.get(major);
  return entry === undefined ? null : join(packageShimRoot(), entry);
}

/** Bundled-copy forwarders: a virtual declaration module beside a bundle
 * (`<bundle>.<binding>.shim.d.ts`) that re-exports the shim standing in
 * for a bundled package, so the checker loads the shim through it, and
 * module resolution answers the shim itself for its path. */
const bundledForwarders = new Map<string, string>();

/** The forwarder declaration text for a bundled copy of a shimmed package
 * and records its path; the bundle's call sites require the forwarder's
 * extensionless path. */
export function bundledShimForwarder(declPath: string, shimPath: string): string {
  bundledForwarders.set(declPath.split("\\").join("/"), shimPath);
  const target = JSON.stringify(tsgoPath(shimPath));
  const shim = [...IMPLEMENTATION_SHIMS.values()].find((entry) =>
    [...entry.versions.values()].some((v) => join(packageShimRoot(), v) === shimPath),
  );
  const defaultLine = shim?.defaultExport === true ? `export { default } from ${target};\n` : "";
  return `// scriptc: this bundled package compiles from its built-in implementation.\nexport * from ${target};\n${defaultLine}`;
}

/** True for a bundled-copy forwarder's path (the --npm-static shadow keeps
 * it visible where it hides the package's other declaration files). */
export function isBundledShimForwarder(path: string): boolean {
  return bundledForwarders.has(path.split("\\").join("/"));
}

/** The shim a resolved module path forwards to, or the path itself. */
export function throughBundledShimForwarder(resolved: string): string {
  return bundledForwarders.get(resolved.split("\\").join("/")) ?? resolved;
}

/** Every implementation module the registry ships (absolute paths), for
 * the guard test that compiles each one. */
export function packageShimEntries(): string[] {
  const entries = new Set<string>();
  for (const shim of IMPLEMENTATION_SHIMS.values()) {
    for (const entry of shim.versions.values()) entries.add(join(packageShimRoot(), entry));
    for (const entry of shim.variants ?? []) entries.add(join(packageShimRoot(), entry));
    for (const subpath of shim.subpaths ?? [])
      for (const entry of subpath.versions.values()) entries.add(join(packageShimRoot(), entry));
  }
  return [...entries].sort();
}

/** Package names the project marks never loaded. */
let unloadedPackages: ReadonlySet<string> = new Set();

/** Reads the project's package-shim configuration: the `scriptc.packages`
 * entries marked "unloaded", and those with `"shapes": false`, in the
 * entry's nearest package.json (project-config.ts validates the rest).
 * Called once per program load. */
export function configurePackageShims(entryPath: string): void {
  const packages = new Set<string>();
  const noShapes = new Set<string>();
  for (const [name, setting] of readProjectConfig(entryPath).packages) {
    if (setting.unloaded) packages.add(name);
    if (!setting.shapes) noShapes.add(name);
  }
  unloadedPackages = packages;
  shapelessPackages = noShapes;
}

let shapelessPackages: ReadonlySet<string> = new Set();

/** Packages the project compiles without shape inference's overlay
 * (`"scriptc": { "packages": { "<name>": { "shapes": false } } }`). */
export function isShapelessPackage(name: string): boolean {
  return shapelessPackages.has(name);
}

/** True when `--npm-static` leaves the package `name` out of its package
 * list: the project marks it never loaded, or the registry implements it
 * and the version installed for `entryPath` has an entry module or is not
 * one of the entry's `sourceVersions`. */
export function npmStaticOmitsPackage(entryPath: string, name: string): boolean {
  if (unloadedPackages.has(name)) return true;
  const shim = IMPLEMENTATION_SHIMS.get(name);
  if (shim === undefined) return false;
  const dir = installedPackageDir(entryPath, name);
  const major = dir === null ? null : installedMajorVersion(dir, name);
  return major === null || shim.versions.has(major) || !shim.sourceVersions?.has(major);
}

/** True when `specifier` names a package the project marks never loaded. */
export function isUnloadedPackage(specifier: string): boolean {
  if (unloadedPackages.size === 0) return false;
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#")) {
    return false;
  }
  return unloadedPackages.has(packageNameOfSpecifier(specifier));
}

const installedCache = new Map<string, string | null>();

/** The installed package directory Node's resolution would reach for
 * `name` from `fromFile` (node_modules walked upward, realpath'd). */
function installedPackageDir(fromFile: string, name: string): string | null {
  const start = dirname(resolve(fromFile));
  const key = `${start}\0${name}`;
  const cached = installedCache.get(key);
  if (cached !== undefined) return cached;
  let found: string | null = null;
  for (let dir = start; ;) {
    const candidate = join(dir, "node_modules", name);
    if (trackedDirectoryExists(candidate)) {
      found = trackedRealpath(candidate) ?? candidate;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  installedCache.set(key, found);
  return found;
}

/** The installed package's name and major version from its package.json,
 * or null when either is missing. */
function installedPackageVersion(pkgDir: string): { name: string; major: number } | null {
  const text = trackedReadFile(join(pkgDir, "package.json"));
  if (text === null) return null;
  let pkg: { name?: unknown; version?: unknown };
  try {
    pkg = JSON.parse(text) as { name?: unknown; version?: unknown };
  } catch {
    return null;
  }
  if (typeof pkg.name !== "string" || typeof pkg.version !== "string") return null;
  return { name: pkg.name, major: Number(/^(\d+)\./.exec(pkg.version)?.[1] ?? NaN) };
}

/** The major version of the package `name` installed at `pkgDir`, or null. */
function installedMajorVersion(pkgDir: string, name: string): number | null {
  const installed = installedPackageVersion(pkgDir);
  return installed === null || installed.name !== name ? null : installed.major;
}

/** The shim entry for an installed package directory, or null when the
 * directory is not a registered package at a supported major version. */
function shimEntryForPackageDir(pkgDir: string, expectedName: string | null): string | null {
  const installed = installedPackageVersion(pkgDir);
  if (installed === null) return null;
  if (expectedName !== null && installed.name !== expectedName) return null;
  const shim = IMPLEMENTATION_SHIMS.get(installed.name);
  if (shim === undefined) return null;
  const entry = shim.versions.get(installed.major);
  if (entry === undefined) return null;
  return join(packageShimRoot(), shim.variant?.(pkgDir) ?? entry);
}

/** The shim module an exported subpath's installation resolves to, or null
 * when the package is not installed at a supported version, or the subpath
 * has no shim there. */
function subpathShimEntryFor(pkgDir: string, expectedName: string, subpath: string): string | null {
  const installed = installedPackageVersion(pkgDir);
  if (installed === null || installed.name !== expectedName) return null;
  const shim = IMPLEMENTATION_SHIMS.get(installed.name);
  const entry = shim?.subpaths?.find((candidate) => candidate.subpath === subpath);
  if (entry === undefined) return null;
  const version = entry.versions.get(installed.major);
  return version === undefined ? null : join(packageShimRoot(), version);
}

/** The shim module `specifier` resolves to from `fromFile`, or null: the
 * package's main entry, or one of the exported subpaths a registry entry
 * implements itself. */
export function packageShimFor(fromFile: string, specifier: string): string | null {
  const name = packageNameOfSpecifier(specifier);
  const shim = IMPLEMENTATION_SHIMS.get(name);
  if (shim === undefined) return null;
  const dir = installedPackageDir(fromFile, name);
  if (dir === null) return null;
  if (specifier.length === name.length) return shimEntryForPackageDir(dir, name);
  if (shim.subpaths === undefined) return null;
  return subpathShimEntryFor(dir, name, specifier.slice(name.length + 1));
}

/** The builtin a bare specifier's module is on Node 24, as installed where
 * Node's resolution from `fromFile` finds it, or null. A package the
 * project marks unloaded has no alias: its require throws MODULE_NOT_FOUND. */
export function builtinPackageAliasFor(fromFile: string, specifier: string): BuiltinAlias | null {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#"))
    return null;
  if (isUnloadedPackage(specifier)) return null;
  const name = packageNameOfSpecifier(specifier);
  if (!BUILTIN_ALIAS_PACKAGES.has(name)) return null;
  const dir = installedPackageDir(fromFile, name);
  if (dir === null) return null;
  const text = trackedReadFile(join(dir, "package.json"));
  if (text === null) return null;
  let pkg: { name?: unknown; version?: unknown };
  try {
    pkg = JSON.parse(text) as { name?: unknown; version?: unknown };
  } catch {
    return null;
  }
  if (pkg.name !== name || typeof pkg.version !== "string") return null;
  return builtinAliasOf(name, pkg.version, specifier.slice(name.length).replace(/^\//, ""));
}

/** True when a bare specifier is served by a shim or marked unloaded: it is
 * not an npm import for the npm-static machinery. */
export function isShimmedImport(fromFile: string, specifier: string): boolean {
  return isUnloadedPackage(specifier) || packageShimFor(fromFile, specifier) !== null;
}

/** The shimmed package whose declaration entry `path` is, with the
 * package directory: `<pkg>/index.d.ts`, or the entry's own `typesFile`. */
function shimOfDeclarationPath(path: string): { pkgDir: string; shim: ImplementationShim } | null {
  if (!/\.d\.[cm]?ts$/.test(path)) return null;
  if (path.endsWith("/index.d.ts")) {
    const pkgDir = dirname(path);
    const shim = IMPLEMENTATION_SHIMS.get(pkgDir.slice(pkgDir.lastIndexOf("/") + 1));
    if (shim !== undefined && shim.typesFile === undefined) return { pkgDir, shim };
  }
  for (const shim of IMPLEMENTATION_SHIMS.values()) {
    if (shim.typesFile === undefined) continue;
    const suffix = `/${shim.name}/${shim.typesFile}`;
    if (path.endsWith(suffix))
      return { pkgDir: path.slice(0, path.length - suffix.length + shim.name.length + 1), shim };
  }
  return null;
}

/** The shim module a subpath's installed declaration entry reads as, or
 * null. The package directory is the path before the package name. */
function subpathShimOfDeclarationPath(path: string): string | null {
  if (!/\.d\.[cm]?ts$/.test(path)) return null;
  for (const shim of IMPLEMENTATION_SHIMS.values()) {
    for (const subpath of shim.subpaths ?? []) {
      for (const typesFile of subpath.typesFiles) {
        const suffix = `/${shim.name}/${typesFile}`;
        if (!path.endsWith(suffix)) continue;
        const pkgDir = path.slice(0, path.length - suffix.length + shim.name.length + 1);
        return subpathShimEntryFor(pkgDir, shim.name, subpath.subpath);
      }
    }
  }
  return null;
}

/** The name part of the copy of a shimmed package's declaration entry that
 * serves the installed declarations themselves (see
 * packageShimDeclarationText): `index.d.ts` reads as
 * `index.scriptc-installed.d.ts` beside it, in the same directory so the
 * entry's own relative re-exports resolve unchanged. */
const INSTALLED_TYPES_MARKER = ".scriptc-installed";

/** The copy path of a declaration entry: `index.d.ts` ->
 * `index.scriptc-installed.d.ts`, and the same insertion for a `.d.mts` or
 * `.d.cts` entry. */
function installedTypesCopyOf(declPath: string): string | null {
  const ext = /\.d\.(?:ts|mts|cts)$/.exec(declPath);
  return ext === null ? null : `${declPath.slice(0, ext.index)}${INSTALLED_TYPES_MARKER}${ext[0]}`;
}

/** The declaration entry a copy path copies, or null when `path` is not
 * one. */
function installedTypesSourceOf(copyPath: string): string | null {
  const at = copyPath.lastIndexOf(`${INSTALLED_TYPES_MARKER}.d.`);
  if (at < 0) return null;
  const source = `${copyPath.slice(0, at)}${copyPath.slice(at + INSTALLED_TYPES_MARKER.length)}`;
  return /\.d\.(?:ts|mts|cts)$/.test(source) ? source : null;
}

/** Whether `path` is the copy of a shimmed package's declaration entry: the
 * virtual file the checker resolves the installed types through. */
export function isShimInstalledTypesCopy(path: string): boolean {
  const source = installedTypesSourceOf(path);
  if (source === null) return false;
  return shimOfDeclarationPath(source) !== null || subpathShimOfDeclarationPath(source) !== null;
}

/** The name of the package whose declaration entry `path` is, for the copy
 * path's own file: the registry's entry for it, subpath entries included. */
function installedTypesPackageOf(path: string): string | null {
  const located = shimOfDeclarationPath(path);
  if (located !== null) return located.shim.name;
  for (const shim of IMPLEMENTATION_SHIMS.values()) {
    for (const subpath of shim.subpaths ?? []) {
      if (subpath.typesFiles.some((typesFile) => path.endsWith(`/${shim.name}/${typesFile}`)))
        return shim.name;
    }
  }
  return null;
}

/** Whether `specifier` names the package itself or a subpath the registry
 * shims for it: the modules a package's own declarations augment when they
 * name it. */
function namesShimmedModule(specifier: string, name: string): boolean {
  if (specifier === name) return true;
  return (
    IMPLEMENTATION_SHIMS.get(name)?.subpaths?.some(
      (subpath) => specifier === `${name}/${subpath.subpath}`,
    ) ?? false
  );
}

/** A token of a declaration file: an identifier, a string literal's contents,
 * or one punctuation character. Comments, whitespace and template literal
 * types produce none. */
interface DeclarationToken {
  kind: "identifier" | "string" | "punctuation";
  text: string;
  start: number;
  end: number;
}

/** Whether `char` starts an identifier. */
function isIdentifierStart(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 36;
}

/** Whether `char` continues an identifier. */
function isIdentifierPart(char: string): boolean {
  const code = char.charCodeAt(0);
  return isIdentifierStart(char) || (code >= 48 && code <= 57);
}

/** The tokens of a declaration file's text. A declaration file holds no
 * regular expression literals, so its identifiers, strings and braces are
 * enough to find the statements and the blocks they open. */
function declarationTokens(text: string): DeclarationToken[] {
  const tokens: DeclarationToken[] = [];
  let at = 0;
  while (at < text.length) {
    const char = text[at]!;
    const next = text[at + 1];
    if (char === "/" && next === "/") {
      const end = text.indexOf("\n", at + 2);
      at = end < 0 ? text.length : end;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = text.indexOf("*/", at + 2);
      at = end < 0 ? text.length : end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      let cursor = at + 1;
      while (cursor < text.length && text[cursor] !== char && text[cursor] !== "\n") {
        cursor += text[cursor] === "\\" ? 2 : 1;
      }
      const contentEnd = Math.min(cursor, text.length);
      const end = Math.min(cursor + 1, text.length);
      tokens.push({ kind: "string", text: text.slice(at + 1, contentEnd), start: at, end });
      at = end;
      continue;
    }
    // A template literal type (`${string}-${number}` in backticks) declares
    // nothing; its text is skipped as one literal.
    if (char === "`") {
      let cursor = at + 1;
      while (cursor < text.length && text[cursor] !== "`") {
        cursor += text[cursor] === "\\" ? 2 : 1;
      }
      at = Math.min(cursor + 1, text.length);
      continue;
    }
    if (isIdentifierStart(char)) {
      let end = at + 1;
      while (end < text.length && isIdentifierPart(text[end]!)) end++;
      tokens.push({ kind: "identifier", text: text.slice(at, end), start: at, end });
      at = end;
      continue;
    }
    if (/\s/.test(char)) {
      at++;
      continue;
    }
    tokens.push({ kind: "punctuation", text: char, start: at, end: at + 1 });
    at++;
  }
  return tokens;
}

/** For each token, the index of the token closing it when it is a `{`, or -1
 * (for every other token, and for a `{` the text never closes). One pass with
 * a stack of open braces, so finding every block's end costs time linear in
 * the tokens however many blocks a malformed file leaves open: searching
 * forward from each opening instead rescans to the end of the file for every
 * unterminated one. */
function braceCloses(tokens: readonly DeclarationToken[]): Int32Array {
  const closes = new Int32Array(tokens.length).fill(-1);
  const open: number[] = [];
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind !== "punctuation") continue;
    if (token.text === "{") open.push(index);
    else if (token.text === "}") {
      const opener = open.pop();
      if (opener !== undefined) closes[opener] = index;
    }
  }
  return closes;
}

/** The declaration keywords that begin a statement of a declaration file. */
const DECLARATION_KEYWORDS = new Set([
  "abstract",
  "class",
  "const",
  "declare",
  "enum",
  "function",
  "interface",
  "let",
  "module",
  "namespace",
  "type",
  "var",
]);

/** An ambient module block's body as a copy's own declarations: every member
 * of such a block is exported, with or without the keyword, so each top-level
 * declaration that omits it gains one. */
function exportedBlockBody(
  text: string,
  tokens: readonly DeclarationToken[],
  from: number,
  to: number,
  bodyStart: number,
): string {
  const bodyEnd = tokens[to]?.start ?? text.length;
  let out = "";
  let copied = bodyStart;
  let depth = 0;
  let statementStart = true;
  let exported = false;
  for (let index = from; index < to; index++) {
    const token = tokens[index]!;
    if (token.kind === "punctuation") {
      if (token.text === "{") depth++;
      else if (token.text === "}") {
        depth--;
        if (depth === 0) {
          statementStart = true;
          exported = false;
        }
      } else if (depth === 0) {
        statementStart = token.text === ";";
        if (statementStart) exported = false;
      }
      continue;
    }
    if (depth !== 0) {
      statementStart = false;
      continue;
    }
    if (!statementStart) continue;
    if (token.kind === "identifier" && token.text === "export") {
      exported = true;
      statementStart = false;
      continue;
    }
    if (token.kind === "identifier" && DECLARATION_KEYWORDS.has(token.text) && !exported) {
      out += `${text.slice(copied, token.start)}export `;
      copied = token.start;
      exported = true;
    }
    statementStart = false;
  }
  return out + text.slice(copied, bodyEnd);
}

/** The text a copy of a package's declaration entry serves: the entry with
 * each self-augmentation unwrapped, so its declarations become the copy's own
 * rather than an augmentation of the module it names.
 *
 * A package that augments itself (`declare module "hot-shots" { … }` in its
 * own types) names the module the installed entry reads as — the shim — so
 * loading the copy beside it merged those declarations back into the shim, and
 * ordinary use of a shimmed name then resolved as installed code and fell back
 * to a Node island. Unwrapped, the same declarations stay the copy's,
 * reachable through the entry's type-only re-export, and the shim keeps
 * winning for every name it declares. */
function withoutSelfAugmentation(text: string, name: string): string {
  const tokens = declarationTokens(text);
  const closes = braceCloses(tokens);
  let out = "";
  let copied = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    const keyword = tokens[index + 1];
    const specifier = tokens[index + 2];
    const brace = tokens[index + 3];
    if (
      token.kind !== "identifier" ||
      token.text !== "declare" ||
      keyword?.kind !== "identifier" ||
      keyword.text !== "module" ||
      specifier?.kind !== "string" ||
      !namesShimmedModule(specifier.text, name) ||
      brace?.kind !== "punctuation" ||
      brace.text !== "{"
    )
      continue;
    const close = closes[index + 3]!;
    // An unterminated block leaves the entry malformed: serve it as published
    // rather than guess where the block was meant to end.
    if (close < 0) return text;
    out +=
      text.slice(copied, token.start) +
      exportedBlockBody(text, tokens, index + 4, close, brace.end);
    copied = tokens[close]!.end;
    index = close;
  }
  return out + text.slice(copied);
}

/** Whether `text` is a module: one of its own top-level `import` or `export`
 * statements, the syntax that keeps its declarations out of the global
 * scope. */
function hasModuleSyntax(text: string): boolean {
  const tokens = declarationTokens(text);
  let depth = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!;
    if (token.kind === "punctuation") {
      if (token.text === "{") depth++;
      else if (token.text === "}") depth--;
      continue;
    }
    if (depth !== 0 || token.kind !== "identifier") continue;
    if (token.text === "export") return true;
    // `import("x")` is a type expression, not a statement.
    if (token.text === "import" && tokens[index + 1]?.text !== "(") return true;
  }
  return false;
}

/** The installed declaration text a copy serves: the entry as the package
 * publishes it, with its own augmentations unwrapped, for the checker's
 * type-only names. */
function installedTypesCopyText(path: string): string | null {
  if (!isShimInstalledTypesCopy(path)) return null;
  const source = installedTypesSourceOf(path)!;
  const text = trackedReadFile(source);
  if (text === null) return null;
  const name = installedTypesPackageOf(source);
  if (name === null) return text;
  const unwrapped = withoutSelfAugmentation(text, name);
  if (unwrapped === text) return text;
  // A script entry's declarations would become global once unwrapped: make the
  // copy a module, so they stay its own and serve only through the entry's
  // type-only re-export.
  return hasModuleSyntax(unwrapped) ? unwrapped : `${unwrapped}\nexport {};\n`;
}

/** The specifier a shadowed declaration entry re-exports its installed
 * types through, beside itself and with the extension its own module kind
 * resolves: a copy keeps the entry's resolution mode. */
function installedTypesSpecifier(entryPath: string, copyPath: string): string {
  const ext = entryPath.endsWith(".d.mts") ? ".mjs" : entryPath.endsWith(".d.cts") ? ".cjs" : ".js";
  return `./${basename(copyPath).replace(/\.d\.(?:ts|mts|cts)$/, ext)}`;
}

/** The shadowed declaration text of a shimmed package's entry: the shim's
 * exports first, then the installed declarations' types only.
 *
 * A name the installed package declares but the shim does not implement
 * stays usable in type positions (an erased `import type`, #5478), while a
 * value use of it still fails: the type-only export has no value meaning
 * ("only refers to a type"). A name both declare resolves to the shim's own
 * (the first `export *` answers it), so the runtime's types stay the shim's
 * and the shim keeps its rule that an unimplemented export is a compile-time
 * error to use as a value. */
function shimDeclarationText(entryPath: string, shimText: string): string {
  const copy = installedTypesCopyOf(entryPath);
  if (copy === null) return shimText;
  const specifier = JSON.stringify(installedTypesSpecifier(entryPath, copy));
  return `${shimText}export type * from ${specifier};\n`;
}

/** The fs-shadow answer for a shimmed package's declaration entry: the
 * installed entry reads as a re-export of the version's shim module, so the
 * checker types each importer against its own version. Its copy
 * (`index.scriptc-installed.d.ts`) reads as the installed declarations
 * themselves, with the package's own module augmentations unwrapped so they
 * stay the copy's rather than merging into the shim. Undefined for every
 * other path. */
export function packageShimDeclarationText(path: string): string | undefined {
  const installed = installedTypesCopyText(path);
  if (installed !== null) return installed;
  const subpath = subpathShimOfDeclarationPath(path);
  if (subpath !== null) {
    const target = JSON.stringify(tsgoPath(subpath));
    return shimDeclarationText(
      path,
      `// scriptc: this package subpath compiles from its built-in implementation.\nexport * from ${target};\n`,
    );
  }
  const located = shimOfDeclarationPath(path);
  if (located === null) return undefined;
  const { pkgDir, shim } = located;
  const name = shim.name;
  // A DefinitelyTyped twin (`@types/fs-extra`) types a package that ships no
  // declarations. Nothing at its path names the installed runtime version,
  // so it reads as the shim only when every supported version shares one
  // module.
  const viaTypes = dirname(pkgDir).endsWith("/@types");
  const entries = new Set(shim.versions.values());
  const entry = viaTypes
    ? entries.size === 1
      ? join(packageShimRoot(), [...entries][0]!)
      : null
    : shimEntryForPackageDir(pkgDir, name);
  if (entry === null) return undefined;
  const target = JSON.stringify(tsgoPath(entry));
  const defaultLine = shim.defaultExport === true ? `export { default } from ${target};\n` : "";
  return shimDeclarationText(
    path,
    `// scriptc: this package compiles from its built-in implementation.\nexport * from ${target};\n${defaultLine}`,
  );
}

/** True for a file of the shipped package shims. They are compiler-owned
 * implementations, type-checked by scriptc's own tests: like library
 * declarations under skipLibCheck, a project's lib and @types/node choice
 * must not turn their internals into the project's type errors. */
export function isPackageShimFile(fileName: string): boolean {
  const root = tsgoPath(packageShimRoot());
  return fileName.startsWith(root.endsWith("/") ? root : `${root}/`);
}

/** True for a name a shipped shim may declare as a bodiless runtime
 * intrinsic (lower-calls.ts lowers its calls to runtime calls). */
export function isShimIntrinsicName(name: string): boolean {
  return (
    name.startsWith("scriptcUnixDgram") ||
    name === "scriptcResponseLight" ||
    name === FETCH_DISPATCHER_HOOK
  );
}

/** The intrinsic the built-in undici calls once, when its module starts,
 * with the function the global fetch hands a request to when the init
 * carries a dispatcher (fetch-dispatcher.ts). */
export const FETCH_DISPATCHER_HOOK = "scriptcFetchDispatcherHook";

/** Resets per-compile caches. */
export function clearPackageShimCaches(): void {
  installedCache.clear();
  bundledForwarders.clear();
}
