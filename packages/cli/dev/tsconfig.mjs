// The nearest tsconfig.json, enough of it for module resolution: JSONC
// parsing, `extends`, `baseUrl` and `paths`. Files and references are not
// used; the dev loader only needs the mappings a scriptc build honors.

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, parse, resolve } from "node:path";

/** Removes comments and trailing commas from JSONC without touching string
 * contents. */
export function parseJsonc(text) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const character = text[i];
    if (inString) {
      out += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      out += character;
      continue;
    }
    if (character === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (character === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      out += " ";
      continue;
    }
    out += character;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function readConfig(path) {
  const text = readFileSync(path, "utf8");
  try {
    return { path, document: JSON.parse(parseJsonc(text)) };
  } catch (error) {
    throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function resolveExtends(specifier, fromDirectory) {
  if (specifier.startsWith(".") || isAbsolute(specifier)) {
    const base = resolve(fromDirectory, specifier);
    for (const candidate of [base, `${base}.json`, resolve(base, "tsconfig.json")])
      if (existsSync(candidate) && !candidate.endsWith("/") && candidate.endsWith(".json"))
        return candidate;
    return null;
  }
  try {
    const requireFrom = createRequire(resolve(fromDirectory, "noop.js"));
    return requireFrom.resolve(
      specifier.endsWith(".json") ? specifier : `${specifier}/tsconfig.json`,
    );
  } catch {
    try {
      const requireFrom = createRequire(resolve(fromDirectory, "noop.js"));
      return requireFrom.resolve(specifier);
    } catch {
      return null;
    }
  }
}

/** The config's compiler options with its `extends` chain applied.
 *
 * tsc resolves every `paths` target against the effective `baseUrl`, which
 * the nearest config that declares one sets, resolved against that config's
 * own directory. Without a `baseUrl`, targets belong to the nearest config
 * that declares `paths`. Both declarations therefore travel up the chain
 * with the directory that made them.
 *
 * An `extends` array merges each entry on its own, so two entries may share a
 * base config. The cycle guard therefore follows one chain at a time: it
 * copies the chain so far instead of adding to it, and a config reached twice
 * on the same chain is the only cycle. */
function mergedOptions(path, ancestors = new Set()) {
  if (ancestors.has(path)) throw new Error(`${path}: tsconfig extends cycle`);
  const seen = new Set(ancestors).add(path);
  const { document } = readConfig(path);
  const directory = dirname(path);
  const parents =
    document.extends === undefined
      ? []
      : Array.isArray(document.extends)
        ? document.extends
        : [document.extends];
  let options = {};
  let baseUrl = null;
  let paths = null;
  for (const parent of parents) {
    if (typeof parent !== "string") continue;
    const parentPath = resolveExtends(parent, directory);
    if (parentPath === null) continue;
    const inherited = mergedOptions(parentPath, seen);
    options = { ...options, ...inherited.options };
    if (inherited.baseUrl !== null) baseUrl = inherited.baseUrl;
    if (inherited.paths !== null) paths = inherited.paths;
  }
  const declared = document.compilerOptions ?? {};
  options = { ...options, ...declared };
  if (typeof declared.baseUrl === "string") baseUrl = { value: declared.baseUrl, directory };
  if (declared.paths !== null && typeof declared.paths === "object")
    paths = { value: declared.paths, directory };
  const effectiveBaseUrl =
    baseUrl !== null
      ? resolve(baseUrl.directory, baseUrl.value)
      : paths !== null
        ? paths.directory
        : directory;
  const absolutePaths =
    paths === null
      ? null
      : Object.fromEntries(
          Object.entries(paths.value).map(([key, targets]) => [
            key,
            (Array.isArray(targets) ? targets : [targets]).map((target) =>
              typeof target === "string" ? resolve(effectiveBaseUrl, target) : target,
            ),
          ]),
        );
  delete options.baseUrl;
  delete options.paths;
  return {
    options: {
      ...options,
      ...(baseUrl === null ? {} : { baseUrl: effectiveBaseUrl }),
      ...(absolutePaths === null ? {} : { paths: absolutePaths }),
    },
    directory,
    baseUrl,
    paths,
  };
}

/** The nearest tsconfig.json above `startDirectory`, or null. */
export function findTsconfig(startDirectory) {
  let directory = resolve(startDirectory);
  for (;;) {
    const candidate = resolve(directory, "tsconfig.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

/** The project's resolution data: absolute `paths` candidates, the directory
 * relative mappings resolve from, and the config path. */
export function loadProjectResolution(startDirectory) {
  const configPath = findTsconfig(startDirectory);
  if (configPath === null)
    return { configPath: null, baseDirectory: resolve(startDirectory), paths: null };
  const { options } = mergedOptions(configPath);
  const paths = options.paths && typeof options.paths === "object" ? options.paths : null;
  return {
    configPath,
    baseDirectory: typeof options.baseUrl === "string" ? options.baseUrl : dirname(configPath),
    paths,
  };
}

/** The files a path mapping's target may name, in TypeScript's bundler
 * order. The target is already substituted and absolute. */
export function extensionCandidates(target) {
  const { dir, ext, base } = parse(target);
  const stem = base.slice(0, base.length - ext.length);
  const substitutions = {
    ".js": [".ts", ".tsx", ".js", ".jsx"],
    ".jsx": [".tsx", ".ts", ".jsx", ".js"],
    ".mjs": [".mts", ".mjs"],
    ".cjs": [".cts", ".cjs"],
  };
  const candidates = [];
  if (substitutions[ext])
    for (const replacement of substitutions[ext]) candidates.push(resolve(dir, stem + replacement));
  else if (ext !== "") candidates.push(target);
  for (const extension of [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"])
    candidates.push(target + extension);
  for (const extension of [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"])
    candidates.push(resolve(target, `index${extension}`));
  return candidates;
}
