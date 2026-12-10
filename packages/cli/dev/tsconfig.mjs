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

/** The config's compiler options with its `extends` chain applied. */
function mergedOptions(path, seen = new Set()) {
  if (seen.has(path)) throw new Error(`${path}: tsconfig extends cycle`);
  seen.add(path);
  const { document } = readConfig(path);
  const directory = dirname(path);
  const parents =
    document.extends === undefined
      ? []
      : Array.isArray(document.extends)
        ? document.extends
        : [document.extends];
  let options = {};
  for (const parent of parents) {
    if (typeof parent !== "string") continue;
    const parentPath = resolveExtends(parent, directory);
    if (parentPath === null) continue;
    const inherited = mergedOptions(parentPath, seen);
    options = { ...options, ...inherited.options };
  }
  const declared = document.compilerOptions ?? {};
  // A relative baseUrl belongs to the config that declares it: resolve it
  // there, not against the inheriting config. Paths targets are made
  // absolute against the baseUrl in effect for this config, so inherited
  // aliases keep the directory their own config meant.
  const baseUrl =
    typeof declared.baseUrl === "string"
      ? resolve(directory, declared.baseUrl)
      : (options.baseUrl ?? directory);
  const paths =
    declared.paths !== null && typeof declared.paths === "object"
      ? Object.fromEntries(
          Object.entries(declared.paths).map(([key, targets]) => [
            key,
            (Array.isArray(targets) ? targets : [targets]).map((target) =>
              typeof target === "string" ? resolve(baseUrl, target) : target,
            ),
          ]),
        )
      : null;
  options = { ...options, ...declared, baseUrl, ...(paths === null ? {} : { paths }) };
  return { options, directory };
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
