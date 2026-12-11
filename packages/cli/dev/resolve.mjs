// The development loop's module resolution: the pieces `scriptc build`
// applies that Node.js does not. Node evaluates a package's conditions in
// object key order, so `--conditions=scriptc` alone chooses an earlier
// "node" branch over a later "scriptc" branch; this hook applies scriptc's
// order. It also applies the nearest tsconfig's `paths` and the bundler
// extension rules (`.js` → `.ts`, extensionless imports, directory
// indexes), and finds the bundled @scriptc/* shims when a project has not
// installed them.

import { existsSync, readFileSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, isAbsolute, join, resolve as resolvePath, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extensionCandidates, loadProjectResolution } from "./tsconfig.mjs";

const SHIM_FILES = {
  "@scriptc/experimental": "experimental/index.js",
  "@scriptc/experimental/dual-run": "experimental/dual-run.js",
  "@scriptc/experimental/dual-run/reporter": "experimental/dual-run/reporter.js",
  "@scriptc/experimental/register": "experimental/register.js",
  "@scriptc/node": "node/index.js",
  "@scriptc/threads": "threads/index.js",
};

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function splitSuffix(specifier) {
  // A leading `#` is part of a package-import specifier (`#value`), not a
  // fragment separator.
  const found = specifier.length > 1 ? specifier.slice(1).search(/[?#]/) : -1;
  const at = found < 0 ? -1 : found + 1;
  return at < 0
    ? { path: specifier, suffix: "" }
    : { path: specifier.slice(0, at), suffix: specifier.slice(at) };
}

/** The bare package name of a specifier, or null for a relative path, an
 * absolute path, a URL or a builtin. */
export function packageNameOfSpecifier(specifier) {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("#"))
    return null;
  if (/^[A-Za-z][A-Za-z+.-]*:/.test(specifier)) return null;
  const parts = specifier.split("/");
  if (specifier.startsWith("@")) return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
  return parts[0] ?? null;
}

function shimFile(shimsRoots, specifier) {
  const relative = SHIM_FILES[specifier];
  if (relative === undefined) return null;
  for (const root of shimsRoots) {
    const candidate = join(root, relative);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** A cache of parsed package.json files, keyed by path and its modification
 * time, so an edited manifest is read again. */
function createPackageReader() {
  const cache = new Map();
  return (path) => {
    let info;
    try {
      info = statSync(path);
    } catch {
      return null;
    }
    const hit = cache.get(path);
    if (hit !== undefined && hit.mtimeMs === info.mtimeMs && hit.size === info.size)
      return hit.value;
    let value;
    try {
      value = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      value = null;
    }
    cache.set(path, { mtimeMs: info.mtimeMs, size: info.size, value });
    return value;
  };
}

function packageDirectory(name, parentURL, readPackage) {
  const visited = new Set();
  if (parentURL !== undefined && parentURL.startsWith("file:")) {
    let directory = dirname(fileURLToPath(parentURL.split(/[?#]/, 1)[0]));
    for (;;) {
      if (!visited.has(directory)) {
        visited.add(directory);
        const manifest = readPackage(join(directory, "package.json"));
        if (manifest?.name === name) return { directory, manifest };
        const installed = join(directory, "node_modules", name);
        const installedManifest = readPackage(join(installed, "package.json"));
        if (installedManifest !== null)
          return { directory: installed, manifest: installedManifest };
      }
      const parent = dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return null;
}

function conditionOrder(active) {
  const order = ["scriptc", "node"];
  if (active.includes("require") && !active.includes("import")) order.push("require", "import");
  else order.push("import", "require");
  order.push("default");
  return order;
}

function resolveTarget(target, match, active, directory, budget = 0) {
  if (budget > 32) return null;
  if (typeof target === "string") {
    if (!target.startsWith("./")) return null;
    const replaced = match === null ? target : target.replaceAll("*", match);
    const absolute = resolvePath(directory, replaced);
    if (absolute !== directory && !absolute.startsWith(directory + sep)) return null;
    return isFile(absolute) ? absolute : null;
  }
  if (Array.isArray(target)) {
    for (const item of target) {
      const found = resolveTarget(item, match, active, directory, budget + 1);
      if (found !== null) return found;
    }
    return null;
  }
  if (target !== null && typeof target === "object") {
    for (const key of conditionOrder(active)) {
      if (!Object.hasOwn(target, key)) continue;
      if (key !== "default" && !active.includes(key)) continue;
      const found = resolveTarget(target[key], match, active, directory, budget + 1);
      if (found !== null) return found;
    }
  }
  return null;
}

/** The file a package's "exports" names for `subpath` with scriptc's
 * condition order, or null. */
export function resolvePackageExports(manifest, subpath, active, directory) {
  const exported = manifest?.exports;
  if (exported === null || exported === undefined) return null;
  const isSubpathMap =
    typeof exported === "object" &&
    !Array.isArray(exported) &&
    Object.keys(exported).some((key) => key.startsWith("."));
  if (!isSubpathMap) {
    if (subpath !== ".") return null;
    return resolveTarget(exported, null, active, directory);
  }
  if (Object.hasOwn(exported, subpath))
    return resolveTarget(exported[subpath], null, active, directory);
  let best = null;
  for (const key of Object.keys(exported)) {
    const star = key.indexOf("*");
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    if (subpath.length < prefix.length + suffix.length) continue;
    if (best === null || prefix.length > best.prefix.length) best = { key, prefix, suffix };
  }
  if (best === null) return null;
  const match = subpath.slice(best.prefix.length, subpath.length - best.suffix.length);
  return resolveTarget(exported[best.key], match, active, directory);
}

/** The best tsconfig `paths` match for a specifier, or null. */
export function matchPathMapping(paths, specifier) {
  if (paths === null || typeof paths !== "object") return null;
  const list = (value) => (Array.isArray(value) ? value : [value]);
  if (Object.hasOwn(paths, specifier)) return { targets: list(paths[specifier]), match: null };
  let best = null;
  for (const key of Object.keys(paths)) {
    const star = key.indexOf("*");
    if (star < 0) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    if (specifier.length < prefix.length + suffix.length) continue;
    if (best === null || prefix.length > best.prefix.length) best = { key, prefix, suffix };
  }
  if (best === null) return null;
  return {
    targets: list(paths[best.key]),
    match: specifier.slice(best.prefix.length, specifier.length - best.suffix.length),
  };
}

/** Whether a package's exports or imports opt into the scriptc condition. */
function namesScriptcCondition(manifest) {
  const text = JSON.stringify({ exports: manifest?.exports, imports: manifest?.imports });
  return text.includes('"scriptc"');
}

/** The file a package `imports` map (#specifier) names, or null. */
function resolveImports(specifier, parentURL, active, readPackage) {
  if (!specifier.startsWith("#") || parentURL === undefined || !parentURL.startsWith("file:"))
    return null;
  let directory = dirname(fileURLToPath(parentURL.split(/[?#]/, 1)[0]));
  for (;;) {
    const manifest = readPackage(join(directory, "package.json"));
    if (manifest !== null) {
      const imports = manifest.imports;
      if (imports === null || typeof imports !== "object") return null;
      if (Object.hasOwn(imports, specifier))
        return resolveTarget(imports[specifier], null, active, directory);
      let best = null;
      for (const key of Object.keys(imports)) {
        const star = key.indexOf("*");
        if (star < 0) continue;
        const prefix = key.slice(0, star);
        const suffix = key.slice(star + 1);
        if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
        if (specifier.length < prefix.length + suffix.length) continue;
        if (best === null || prefix.length > best.prefix.length) best = { key, prefix, suffix };
      }
      if (best === null) return null;
      const match = specifier.slice(best.prefix.length, specifier.length - best.suffix.length);
      return resolveTarget(imports[best.key], match, active, directory);
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

/** Builds the resolve hook and the project data it shares with the load
 * hook. `shimsRoots` are directories holding experimental/, node/ and
 * threads/, most specific first. */
export function createResolver({
  projectRoot,
  configFrom = projectRoot,
  shimsRoots = [],
  refusals = new Map(),
}) {
  const readPackage = createPackageReader();
  const project = loadProjectResolution(configFrom);

  function refuseBuiltin(specifier) {
    const name = specifier.startsWith("node:") ? specifier.slice(5) : specifier;
    const row = refusals.get(name);
    if (row === undefined) return;
    const error = new Error(row.message.replace(`'${row.binding.module}'`, `'${specifier}'`));
    error.code = row.code;
    throw error;
  }

  function refuseNativeAddon(specifier, url) {
    if (!url.split(/[?#]/, 1)[0].endsWith(".node")) return url;
    throw Object.assign(
      new Error(
        `native addon '${specifier}' requires Node's addon runtime, which is unavailable in scriptc`,
      ),
      { code: "SC2020" },
    );
  }

  function resolved(specifier, url) {
    return { url: refuseNativeAddon(specifier, url), shortCircuit: true };
  }

  function resolveFromPath(specifier, parentURL) {
    const { path: bare, suffix } = splitSuffix(specifier);
    const mapped = matchPathMapping(project.paths, bare);
    if (mapped !== null) {
      for (const target of mapped.targets) {
        const replaced = mapped.match === null ? target : target.replaceAll("*", mapped.match);
        const absolute = isAbsolute(replaced)
          ? replaced
          : resolvePath(project.baseDirectory, replaced);
        for (const candidate of extensionCandidates(absolute))
          if (isFile(candidate)) return pathToFileURL(candidate).href + suffix;
      }
      return null;
    }
    // A bare specifier is a package import or a tsconfig paths match, never a
    // file relative to baseUrl: scriptc build maps only `paths`.
    if (!bare.startsWith(".") && !isAbsolute(bare)) return null;
    const base = isAbsolute(bare)
      ? bare
      : resolvePath(
          parentURL?.startsWith("file:")
            ? dirname(fileURLToPath(parentURL.split(/[?#]/, 1)[0]))
            : projectRoot,
          bare,
        );
    for (const candidate of extensionCandidates(base))
      if (isFile(candidate)) return pathToFileURL(candidate).href + suffix;
    return null;
  }

  function resolveHook(specifier, context, nextResolve) {
    const bare = splitSuffix(specifier).path;
    if (isBuiltin(bare)) {
      refuseBuiltin(specifier);
      return nextResolve(specifier, context);
    }
    if (bare.startsWith("#")) {
      const imported = resolveImports(
        bare,
        context.parentURL,
        context.conditions ?? ["node", "import"],
        readPackage,
      );
      if (imported !== null) return resolved(specifier, pathToFileURL(imported).href);
    }
    const mapped = matchPathMapping(project.paths, bare);
    if (
      !bare.startsWith("#") &&
      (mapped !== null || bare.startsWith(".") || isAbsolute(bare)) &&
      !/^[A-Za-z][A-Za-z+.-]*:/.test(bare)
    ) {
      const resolvedPath = resolveFromPath(specifier, context.parentURL);
      if (resolvedPath !== null) return resolved(specifier, resolvedPath);
    }
    const name = packageNameOfSpecifier(bare);
    const requireOnly =
      context.conditions?.includes("require") === true &&
      context.conditions?.includes("import") !== true;
    if (name !== null && name !== "") {
      const found = packageDirectory(name, context.parentURL, readPackage);
      if (found !== null && namesScriptcCondition(found.manifest)) {
        const subpath = "." + bare.slice(name.length);
        const active = context.conditions ?? ["node", "import"];
        const target = resolvePackageExports(found.manifest, subpath, active, found.directory);
        if (target !== null) return resolved(specifier, pathToFileURL(target).href);
      }
      if (Object.hasOwn(SHIM_FILES, bare)) {
        try {
          return nextResolve(specifier, context);
        } catch {
          const shim = shimFile(shimsRoots, bare);
          if (shim !== null) return resolved(specifier, pathToFileURL(shim).href);
          throw new Error(
            `${bare} is not installed and scriptc dev found no bundled copy; install it with scriptc, or run npm install ${name}`,
          );
        }
      }
      if (found === null && mapped === null && !requireOnly && !bare.startsWith("#")) {
        const error = new Error(`the '${bare}' package (nothing installed resolves it)`);
        error.code = "SC1010";
        throw error;
      }
    } else if (!specifier.startsWith("#")) {
      const resolvedPath = resolveFromPath(specifier, context.parentURL);
      if (resolvedPath !== null) return resolved(specifier, resolvedPath);
    }
    const result = nextResolve(specifier, context);
    if (typeof result?.url === "string") refuseNativeAddon(specifier, result.url);
    return result;
  }

  return { resolve: resolveHook, project };
}
