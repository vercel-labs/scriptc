/** Node package resolution shared by preflight and native module introspection. */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { packageNameOfSpecifier as packageNameOf } from "./workspace-registry.js";
import {
  trackedDirectoryExists,
  trackedFileExists,
  trackedReadFile,
  trackedRealpath,
} from "./input-tracker.js";
import { packageJsonString, parsePackageJson } from "./package-json.js";
import { isUnloadedPackage } from "./package-shims.js";
import { resolveExports, resolveExportsOutcome, resolvePackageImports } from "./resolve.js";

// Node's conditions plus scriptc's own: the package's scriptc branch is
// the code scriptc compiles, so the graph must follow the same branch
// resolveExports selects before node and default.
const NODE_IMPORT_CONDITIONS = new Set(["import", "node", "default", "scriptc"]);

const NODE_REQUIRE_CONDITIONS = new Set(["require", "node", "default", "scriptc"]);

const forbiddenTargetSegment =
  /(^|[\\/])((\.|%2e)(\.|%2e)?|(n|%6e|%4e)(o|%6f|%4f)(d|%64|%44)(e|%65|%45)(_|%5f)(m|%6d|%4d)(o|%6f|%4f)(d|%64|%44)(u|%75|%55)(l|%6c|%4c)(e|%65|%45)(s|%73|%53))([\\/]|$)/i;

const encodedSeparator = /%2f|%5c/i;

function nodeExportConditions(mode: "import" | "require"): ReadonlySet<string> {
  return mode === "import" ? NODE_IMPORT_CONDITIONS : NODE_REQUIRE_CONDITIONS;
}

export interface NpmGraphHost {
  readFile: (path: string) => string | null;
  isFile: (path: string) => boolean;
  isDirectory: (path: string) => boolean;
  /** fs.realpathSync semantics; returns the input when resolution fails. */
  realpath: (path: string) => string;
}

export const realNpmGraphHost: NpmGraphHost = {
  readFile: (path) => {
    return trackedReadFile(path);
  },
  isFile: (path) => trackedFileExists(path),
  isDirectory: (path) => trackedDirectoryExists(path),
  realpath: (path) => trackedRealpath(path) ?? path,
};

interface PkgJson {
  name?: string;
  main?: string;
  module?: string;
  type?: string;
  exports?: unknown;
  imports?: unknown;
}

/** The typed view of a manifest's parsed fields; a field of the wrong type
 * is absent, as in Node. */
function pkgJsonOfText(text: string): PkgJson | null {
  const fields = parsePackageJson(text);
  if (fields === null) return null;
  const pkg: PkgJson = {};
  const name = packageJsonString(fields, "name");
  if (name !== undefined) pkg.name = name;
  const main = packageJsonString(fields, "main");
  if (main !== undefined) pkg.main = main;
  const module = packageJsonString(fields, "module");
  if (module !== undefined) pkg.module = module;
  const type = packageJsonString(fields, "type");
  if (type !== undefined) pkg.type = type;
  if (fields["exports"] !== undefined) pkg.exports = fields["exports"];
  if (fields["imports"] !== undefined) pkg.imports = fields["imports"];
  return pkg;
}

export function packageNameOfPath(path: string): string | null {
  const norm = path.split("\\").join("/");
  const idx = norm.lastIndexOf("/node_modules/");
  if (idx === -1) return null;
  const rest = norm.slice(idx + "/node_modules/".length);
  return rest === "" ? null : packageNameOf(rest);
}

export interface NodeImportRefusal {
  message: string;
  code:
    | "ERR_MODULE_NOT_FOUND"
    | "ERR_PACKAGE_PATH_NOT_EXPORTED"
    | "ERR_UNSUPPORTED_DIR_IMPORT"
    | "ERR_INVALID_PACKAGE_TARGET"
    | "ERR_INVALID_MODULE_SPECIFIER";
  /** file:// url of the resolved target, when the refusal has one (Node's
   * ERR_MODULE_NOT_FOUND carries it for resolved-but-missing, and
   * ERR_UNSUPPORTED_DIR_IMPORT for the directory it names). */
  url?: string;
  /** The class Node throws, when it is not Error (ERR_INVALID_MODULE_SPECIFIER
   * is a TypeError). */
  errorName?: "TypeError";
}

export function probeNodeImportRefusal(
  fromFile: string,
  specifier: string,
  host: NpmGraphHost = realNpmGraphHost,
): NodeImportRefusal | null {
  if (specifier.startsWith("#") || specifier.startsWith("node:")) return null;
  const name = packageNameOf(specifier);
  // A package the project marks never loaded resolves like a missing one.
  if (isUnloadedPackage(specifier)) {
    return {
      code: "ERR_MODULE_NOT_FOUND",
      message: `Cannot find package '${name}' imported from ${resolve(fromFile)}`,
    };
  }
  const parts = specifier.split("/");
  const subparts = specifier.startsWith("@") ? parts.slice(2) : parts.slice(1);
  const subpath = subparts.length > 0 ? `./${subparts.join("/")}` : ".";
  const importer = resolve(fromFile);
  const pkgJsonAt = (dir: string): PkgJson | null => {
    const text = host.readFile(join(dir, "package.json"));
    if (text === null) return null;
    try {
      return JSON.parse(text) as PkgJson;
    } catch {
      return null;
    }
  };
  // The final answer within one package scope (self or node_modules):
  // Node's PACKAGE_EXPORTS_RESOLVE outcome for the subpath.
  const withinScope = (pkgDir: string, pkg: PkgJson): NodeImportRefusal | null => {
    if (pkg.exports === undefined) return null; // legacy resolution — conservative
    const pkgJson = join(pkgDir, "package.json");
    const pkgUrl = pathToFileURL(pkgJson);
    const pkgPath = new URL(".", pkgUrl).pathname;
    const notExported = (): NodeImportRefusal => ({
      code: "ERR_PACKAGE_PATH_NOT_EXPORTED",
      message:
        subpath === "."
          ? `No "exports" main defined in ${pkgJson} imported from ${importer}`
          : `Package subpath '${subpath}' is not defined by "exports" in ${pkgJson} imported from ${importer}`,
    });
    const targetIssue = (target: string): string | null => {
      if (!target.startsWith("./"))
        return target.length === 0 ? "" : '; targets must start with "./"';
      if (forbiddenTargetSegment.test(target.slice(2))) return "";
      if (!new URL(target, pkgUrl).pathname.startsWith(pkgPath)) return "";
      return null;
    };
    const outcome = resolveExportsOutcome(
      pkg.exports,
      subpath,
      NODE_IMPORT_CONDITIONS,
      (entry) => targetIssue(entry) !== null,
    );
    if (outcome.kind === "invalid")
      return {
        code: "ERR_INVALID_PACKAGE_TARGET",
        message: `Invalid "exports" target ${JSON.stringify(outcome.target)} defined for '${subpath}' in the package config ${pkgJson} imported from ${importer}${targetIssue(outcome.target) ?? ""}`,
      };
    if (outcome.kind !== "target") return notExported();
    const resolved = new URL(outcome.target, pkgUrl);
    if (encodedSeparator.test(resolved.pathname))
      return {
        code: "ERR_INVALID_MODULE_SPECIFIER",
        errorName: "TypeError",
        message: `Invalid module "${resolved.pathname}" must not include encoded "/" or "\\" characters imported from ${importer}`,
      };
    const file = fileURLToPath(resolved);
    if (host.isFile(file)) return null;
    if (host.isDirectory(file)) {
      return {
        code: "ERR_UNSUPPORTED_DIR_IMPORT",
        message: `Directory import '${file}' is not supported resolving ES modules imported from ${importer}`,
        url: resolved.href,
      };
    }
    return {
      code: "ERR_MODULE_NOT_FOUND",
      message: `Cannot find module '${file}' imported from ${importer}`,
      url: resolved.href,
    };
  };
  // Node's PACKAGE_SELF_RESOLVE first: the nearest package scope above the
  // importer whose "name" matches AND that carries "exports" answers —
  // finally (its refusals do NOT fall back to node_modules).
  for (let dir = dirname(importer); ;) {
    const pkg = pkgJsonAt(dir);
    if (pkg) {
      if (pkg.name === name && pkg.exports !== undefined) return withinScope(dir, pkg);
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (let dir = dirname(importer); ;) {
    const linkDir = join(dir, "node_modules", name);
    if (host.isDirectory(linkDir)) {
      const pkgDir = host.realpath(linkDir);
      const pkg = pkgJsonAt(pkgDir);
      if (pkg === null) return null; // unreadable manifest — conservative
      return withinScope(pkgDir, pkg);
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return {
        code: "ERR_MODULE_NOT_FOUND",
        message: `Cannot find package '${name}' imported from ${importer}`,
      };
    }
    dir = parent;
  }
}

/** Node's import() refusal for a relative or absolute specifier whose
 * target does not exist: ERR_MODULE_NOT_FOUND naming the resolved path, with
 * the resolved URL. ESM resolution reads the specifier as a URL relative to
 * the importer's file URL and adds no extension: percent escapes are
 * decoded in the path, and a query or fragment stays in the URL only. An
 * existing file or directory answers null, as do other specifier forms and
 * the specifiers Node refuses with another error (a path ending in "/", an
 * encoded "/" or "\", a malformed escape). */
export function probeNodeFileImportRefusal(
  fromFile: string,
  specifier: string,
  host: NpmGraphHost = realNpmGraphHost,
): NodeImportRefusal | null {
  if (!isRelativeImportSpecifier(specifier) && !specifier.startsWith("/")) return null;
  const importer = resolve(fromFile);
  let url: URL;
  let target: string;
  try {
    url = new URL(specifier, pathToFileURL(importer));
    if (url.pathname.endsWith("/") || /%2f|%5c/i.test(url.pathname)) return null;
    target = fileURLToPath(url);
  } catch {
    return null;
  }
  if (host.isFile(target) || host.isDirectory(target)) return null;
  const hint = specifier.startsWith("/") ? commonJsResolveFile(specifier, host) : null;
  return {
    code: "ERR_MODULE_NOT_FOUND",
    message:
      `Cannot find module '${target}' imported from ${importer}` +
      (hint === null || hint === specifier
        ? ""
        : `\nDid you mean to import ${JSON.stringify(hint)}?`),
    url: url.href,
  };
}

function isRelativeImportSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier === "." ||
    specifier === ".."
  );
}

/* Node's ERR_MODULE_NOT_FOUND hint names the file CommonJS resolution of
 * the literal specifier finds: the exact file, the .js/.json/.node
 * extensions, or a directory's package.json main or index. Node resolves a
 * relative specifier for the hint against the process's working directory,
 * which the compiled program only knows when it runs, so only an absolute
 * specifier gets the hint here; the found path is the hint itself. */
const COMMONJS_EXTENSIONS = [".js", ".json", ".node"];

function commonJsResolveFile(request: string, host: NpmGraphHost): string | null {
  const file = (path: string): string | null => (host.isFile(path) ? host.realpath(path) : null);
  const withExtensions = (path: string): string | null => {
    for (const ext of COMMONJS_EXTENSIONS) {
      const found = file(path + ext);
      if (found !== null) return found;
    }
    return null;
  };
  const found = file(request) ?? withExtensions(request);
  if (found !== null) return found;
  if (!host.isDirectory(request)) return null;
  const manifest = host.readFile(join(request, "package.json"));
  const main = manifest === null ? undefined : (pkgJsonOfText(manifest)?.main ?? undefined);
  if (main !== undefined && main !== "") {
    const entry = resolve(request, main);
    const found = file(entry) ?? withExtensions(entry) ?? withExtensions(join(entry, "index"));
    if (found !== null) return found;
  }
  return withExtensions(join(request, "index"));
}

export function probeNodeRequireRefusal(
  fromFile: string,
  specifier: string,
  host: NpmGraphHost = realNpmGraphHost,
): { message: string } | null {
  if (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier === "." ||
    specifier === ".." ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("node:")
  ) {
    return null;
  }
  const name = packageNameOf(specifier);
  const importer = resolve(fromFile);
  // A package the project marks never loaded (package-shims.ts) throws
  // exactly what Node throws when it is not installed.
  if (isUnloadedPackage(specifier)) {
    return { message: `Cannot find module '${specifier}'\nRequire stack:\n- ${importer}` };
  }
  for (let dir = dirname(importer); ;) {
    // A self-scope whose "name" matches: Node's require honors package
    // self-reference — conservative null (resolvable or its own story).
    const pkgText = host.readFile(join(dir, "package.json"));
    if (pkgText !== null) {
      const pkg = pkgJsonOfText(pkgText);
      if (pkg === null) return null; // unreadable manifest — conservative
      if (pkg.name === name) return null;
    }
    if (host.isDirectory(join(dir, "node_modules", name))) return null;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return {
    message: `Cannot find module '${specifier}'\nRequire stack:\n- ${importer}`,
  };
}

export class NodePackageResolver {
  private readonly errors: { message: string }[] = [];
  private readonly pkgJsonCache = new Map<string, PkgJson | null>();
  private readonly formatOverrides = new Map<string, "esm" | "cjs" | "json">();
  constructor(private readonly host: NpmGraphHost = realNpmGraphHost) {}

  resolveForIntrospection(
    fromFile: string,
    specifier: string,
    mode: "import" | "require",
  ): string | null {
    const before = this.errors.length;
    const key = this.resolvePackage(dirname(resolve(fromFile)), specifier, mode, {
      importer: resolve(fromFile),
      chain: [],
      preferModuleField: false,
    });
    this.errors.length = before;
    return key;
  }

  private pkgJsonOf(dir: string): PkgJson | null {
    let cached = this.pkgJsonCache.get(dir);
    if (cached === undefined) {
      const text = this.host.readFile(join(dir, "package.json"));
      cached = text === null ? null : pkgJsonOfText(text);
      this.pkgJsonCache.set(dir, cached);
    }
    return cached;
  }

  private resolveFile(path: string, depth = 0): string | null {
    if (depth > 8) return null; // a "main" cycle — refuse quietly
    if (this.host.isFile(path)) return path;
    for (const ext of [".js", ".json", ".mjs", ".cjs", ".node"]) {
      if (this.host.isFile(path + ext)) return path + ext;
    }
    if (this.host.isDirectory(path)) {
      const dir = this.host.realpath(path);
      const main = this.pkgJsonOf(dir)?.main;
      if (typeof main === "string" && main !== "") {
        const viaMain = this.resolveFile(join(dir, main), depth + 1);
        if (viaMain) return viaMain;
      }
      for (const idx of ["index.js", "index.json", "index.mjs", "index.cjs", "index.node"]) {
        const p = join(path, idx);
        if (this.host.isFile(p)) return p;
      }
    }
    return null;
  }

  private static chainOf(chain: readonly string[], last?: string): string {
    const full = last === undefined ? chain : [...chain, last];
    return full.join(" → ");
  }

  private resolvePackage(
    fromDir: string,
    specifier: string,
    mode: "import" | "require",
    ctx: { importer: string; chain: readonly string[]; preferModuleField?: boolean },
  ): string | null {
    if (specifier.startsWith("#")) {
      return this.resolvePackageImport(fromDir, specifier, mode, ctx);
    }
    const name = packageNameOf(specifier);
    const parts = specifier.split("/");
    const subparts = specifier.startsWith("@") ? parts.slice(2) : parts.slice(1);
    const subpath = subparts.length > 0 ? `./${subparts.join("/")}` : ".";
    const chain = NodePackageResolver.chainOf(ctx.chain, name);
    // Node's PACKAGE_SELF_RESOLVE runs BEFORE any node_modules lookup: the
    // nearest package scope above the importing module whose "name" equals
    // the specifier's package name AND that carries "exports" answers the
    // specifier through its OWN exports map — finally (a refusal there
    // never falls back to node_modules). Common in packages whose internal
    // modules import the package by its published name (benign self-
    // reference cycles); without this rule the up-walk only finds the
    // package when it happens to sit under a node_modules/<name> path.
    for (let dir = fromDir; ;) {
      const selfPkg = this.pkgJsonOf(dir);
      if (selfPkg) {
        if (selfPkg.name === name && selfPkg.exports !== undefined) {
          const fromExports = resolveExports(selfPkg.exports, subpath, nodeExportConditions(mode));
          if (fromExports === null) {
            this.errors.push({
              message:
                `package '${name}' does not export '${subpath}' in its package.json "exports"` +
                ` (self-reference; imported from ${ctx.importer}; dependency chain: ${chain})`,
            });
            return null;
          }
          const resolved = this.resolveFile(join(dir, fromExports));
          if (!resolved) {
            this.errors.push({
              message:
                `package '${name}' resolves its ${subpath === "." ? "entry" : `'${subpath}'`} to '${fromExports}', which does not exist` +
                ` (self-reference; imported from ${ctx.importer}; dependency chain: ${chain})`,
            });
            return null;
          }
          return this.host.realpath(resolved);
        }
        break; // nearest scope decides self-reference — matching or not
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    for (let dir = fromDir; ;) {
      const linkDir = join(dir, "node_modules", name);
      const pkgDir = this.host.isDirectory(linkDir) ? this.host.realpath(linkDir) : null;
      const pkg = pkgDir !== null ? this.pkgJsonOf(pkgDir) : null;
      if (pkgDir !== null && pkg !== null) {
        let target: string;
        let forceEsm = false;
        if (pkg.exports !== undefined) {
          const fromExports = resolveExports(pkg.exports, subpath, nodeExportConditions(mode));
          if (fromExports === null) {
            this.errors.push({
              message:
                `package '${name}' does not export '${subpath}' in its package.json "exports"` +
                ` (imported from ${ctx.importer}; dependency chain: ${chain})`,
            });
            return null;
          }
          target = fromExports;
        } else if (subpath !== ".") {
          target = subpath;
        } else if (
          mode === "import" &&
          ctx.preferModuleField !== false &&
          typeof pkg.module === "string" &&
          pkg.module !== ""
        ) {
          // No "exports": the "module" field names the ESM build (a
          // bundler convention Node itself ignores; embedding prefers the
          // real ES module over require-shimming the CJS "main").
          target = pkg.module;
          forceEsm = true;
        } else {
          target = pkg.main && pkg.main !== "" ? pkg.main : "index.js";
        }
        const resolved = this.resolveFile(join(pkgDir, target));
        if (!resolved) {
          this.errors.push({
            message:
              `package '${name}' resolves its ${subpath === "." ? "entry" : `'${subpath}'`} to '${target}', which does not exist` +
              ` (imported from ${ctx.importer}; dependency chain: ${chain})`,
          });
          return null;
        }
        const key = this.host.realpath(resolved);
        if (forceEsm && !key.endsWith(".mjs") && !key.endsWith(".cjs") && !key.endsWith(".json")) {
          this.formatOverrides.set(key, "esm");
        }
        return key;
      }
      const parent = dirname(dir);
      if (parent === dir) {
        this.errors.push({
          message:
            `cannot find package '${name}' in any node_modules from ${fromDir} up to the root` +
            ` (imported from ${ctx.importer}${ctx.chain.length > 0 ? `; dependency chain: ${chain}` : ""})`,
        });
        return null;
      }
      dir = parent;
    }
  }

  private resolvePackageImport(
    fromDir: string,
    specifier: string,
    mode: "import" | "require",
    ctx: { importer: string; chain: readonly string[]; preferModuleField?: boolean },
  ): string | null {
    let pkgDir: string | null = null;
    let pkg: PkgJson | null = null;
    for (let dir = fromDir; ;) {
      const candidate = this.pkgJsonOf(dir);
      if (candidate !== null) {
        pkgDir = dir;
        pkg = candidate;
        break;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    const chain = NodePackageResolver.chainOf(ctx.chain);
    if (pkgDir === null || pkg === null) {
      this.errors.push({
        message:
          `package import '${specifier}' has no enclosing package.json` +
          ` (imported from ${ctx.importer}${chain === "" ? "" : `; dependency chain: ${chain}`})`,
      });
      return null;
    }
    if (specifier === "#") {
      this.errors.push({
        message:
          `package import '#' is not a valid internal specifier` +
          ` (imported from ${ctx.importer}${chain === "" ? "" : `; dependency chain: ${chain}`})`,
      });
      return null;
    }
    const target = resolvePackageImports(pkg.imports, specifier, nodeExportConditions(mode));
    if (target === null) {
      this.errors.push({
        message:
          `package import '${specifier}' is not defined by "imports" in ${join(pkgDir, "package.json")}` +
          ` (imported from ${ctx.importer}${chain === "" ? "" : `; dependency chain: ${chain}`})`,
      });
      return null;
    }
    if (target.startsWith("./")) {
      const resolved = this.resolveFile(join(pkgDir, target));
      if (resolved === null) {
        this.errors.push({
          message:
            `package import '${specifier}' resolves to '${target}', which does not exist` +
            ` (imported from ${ctx.importer}${chain === "" ? "" : `; dependency chain: ${chain}`})`,
        });
        return null;
      }
      return this.host.realpath(resolved);
    }
    if (
      target.startsWith("#") ||
      target.startsWith("../") ||
      target.startsWith("/") ||
      target === "." ||
      target === ".."
    ) {
      this.errors.push({
        message:
          `package import '${specifier}' has invalid target '${target}' in ${join(pkgDir, "package.json")}` +
          ` (imported from ${ctx.importer}${chain === "" ? "" : `; dependency chain: ${chain}`})`,
      });
      return null;
    }
    return this.resolvePackage(pkgDir, target, mode, ctx);
  }
}
