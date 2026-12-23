// The load hook `scriptc dev` installs in the pinned Node.js process.
//
// It strips TypeScript the way a scriptc build reads it (enums, namespaces
// and parameter properties transformed, source maps kept), refuses the
// builtin modules and native addons a build refuses, and applies scriptc's
// module resolution (resolve.mjs). The transformed JavaScript of a file is
// cached by that file's content, so an edit re-transforms only the file that
// changed; every other file is served from the cache.
//
// Checked casts are not part of this release. The load hook calls
// setCheckedCastRewrite below for a file whose types it must check; a later
// release plugs the compiler-derived cast manifest in there, and nothing else
// in the loop changes.

import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, constants, openSync, readFileSync, writeSync } from "node:fs";
import { mkdirSync, renameSync, rmSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createResolver } from "./resolve.mjs";
import { openTrustedEntry, prepareCacheRoot } from "./paths.mjs";

export const LOADER_VERSION = "1";

let checkedCastRewrite = null;

/** Registers the rewrite a later release applies to a file with checked `as`
 * casts. `rewrite({ url, code, source })` returns the JavaScript to load, or
 * null to load the stripped source unchanged. */
export function setCheckedCastRewrite(rewrite) {
  checkedCastRewrite = rewrite;
}

/** The module type the nearest package.json declares for `path`, or null. */
function packageType(path) {
  let directory = dirname(path);
  for (;;) {
    try {
      const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
      return typeof manifest.type === "string" ? manifest.type : null;
    } catch {
      // No manifest here; try the parent.
    }
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

/** The format for a file Node will not classify itself, such as TypeScript
 * in node_modules: .mts is a module, and .ts follows its package's "type",
 * or its module syntax in a package without one. */
function fallbackFormat(path, code) {
  if (path.endsWith(".mts")) return "module";
  const type = packageType(path);
  if (type === "commonjs") return "commonjs";
  if (type === "module") return "module";
  return /^(?:\s*)(?:import\s|export\s|import\.meta)/m.test(code) ? "module" : "commonjs";
}

function readRefusals(path) {
  const map = new Map();
  if (path === null || !existsSync(path)) return map;
  const table = JSON.parse(readFileSync(path, "utf8"));
  for (const row of table.refusals ?? []) {
    if (row.layer !== "load" || row.binding?.access !== "import") continue;
    const module = row.binding.module;
    if (typeof module !== "string" || typeof row.code !== "string") continue;
    const name = module.startsWith("node:") ? module.slice(5) : module;
    if (!map.has(name)) map.set(name, row);
  }
  return map;
}

/** The content key of one file's transform: the file's text, its URL, the
 * Node.js version, its package's declared type, and whether a checked-cast
 * rewrite contributed to the output. */
function transformKey({ url, source, nodeVersion, type }) {
  return createHash("sha256")
    .update(LOADER_VERSION)
    .update("\0")
    .update(nodeVersion)
    .update("\0")
    .update(url)
    .update("\0")
    .update(type)
    .update("\0")
    .update(checkedCastRewrite === null ? "plain" : "rewritten")
    .update("\0")
    .update(source)
    .digest("hex");
}

/** The cache entry a key's transform lives at, relative to the cache root: the
 * reader walks these components from the root's own directory handles. */
function transformCacheRelative(key, format) {
  return `transform/v${LOADER_VERSION}/${format}/${key}.js`;
}

function transformCachePath(cacheDirectory, key, format) {
  return join(cacheDirectory, ...transformCacheRelative(key, format).split("/"));
}

function readTransform(cache, key, format) {
  // A cached transform is JavaScript this process runs. A directory another
  // user can write is a directory they can plant it in, so the entry is opened
  // one component at a time from the cache root's own directory handles, each
  // without following a link, and the file that is finally open is judged by
  // its own stats before a byte is read: a parent swapped for a link between a
  // check and the read fails the open instead of redirecting it.
  const fd = openTrustedEntry(cache, transformCacheRelative(key, format));
  if (fd === null) return null;
  try {
    return readFileSync(fd, "utf8");
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** Writes one cache entry. The temporary name is random and the file is
 * created exclusively with O_NOFOLLOW and 0600: a name another user could
 * guess is a name they can plant a link at, and following that link would
 * truncate a file outside the cache. The finished file is renamed into place,
 * which replaces a planted entry instead of writing through it. */
export function writeTransform(path, code) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomBytes(12).toString("hex")}.tmp`,
  );
  const flags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  let fd;
  try {
    fd = openSync(temporary, flags, 0o600);
  } catch {
    return; // Nothing was created, so nothing is left behind.
  }
  try {
    writeSync(fd, code);
  } catch {
    closeSync(fd);
    rmSync(temporary, { force: true });
    return;
  }
  closeSync(fd);
  try {
    renameSync(temporary, path);
  } catch {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // The rename failed and the entry stays uncached.
    }
  }
}

/** The transform cache root, or null when it cannot be established as private
 * to this user. The cache holds JavaScript this process runs, so a root that
 * another user owns, can write, or reaches through a link is no cache at all:
 * the loop keeps working without one instead of failing. */
export function openTransformCache(cacheDirectory) {
  if (cacheDirectory === null || cacheDirectory === undefined || cacheDirectory === "") return null;
  try {
    return prepareCacheRoot(cacheDirectory, "SCRIPTC_DEV_CACHE_DIR or SCRIPTC_CACHE_DIR");
  } catch {
    return null;
  }
}

/** Installs the hooks. Called by register.mjs in the pinned process. */
export function registerDevHooks({
  projectRoot,
  configFrom,
  shimsRoots,
  refusalsPath,
  cacheDirectory,
  nodeVersion,
}) {
  if (typeof registerHooks !== "function")
    throw new Error("scriptc dev needs Node.js 24 or newer, for module.registerHooks");
  // register.mjs takes the directory from the environment too, so the
  // private-directory rule holds however scriptc dev was started.
  const cache = openTransformCache(cacheDirectory);
  const refusals = readRefusals(refusalsPath);
  const { resolve } = createResolver({ projectRoot, configFrom, shimsRoots, refusals });

  function load(url, context, nextLoad) {
    if (!url.startsWith("file:")) return nextLoad(url, context);
    const withoutSuffix = url.split(/[?#]/, 1)[0];
    if (!/\.(?:ts|mts)$/.test(withoutSuffix) || withoutSuffix.endsWith(".d.ts"))
      return nextLoad(url, context);
    const path = fileURLToPath(withoutSuffix);
    const source = readFileSync(path, "utf8");
    // A cached transform is keyed by the file's own contents, so a saved file
    // misses the cache and every other file hits it.
    const key =
      cache === null
        ? null
        : transformKey({ url, source, nodeVersion, type: packageType(path) ?? "" });
    if (cache !== null && key !== null) {
      for (const format of ["module", "commonjs"]) {
        const cached = readTransform(cache, key, format);
        if (cached !== null) return { format, source: cached, shortCircuit: true };
      }
    }
    // Node decides the module format from the nearest package.json and the
    // source's own syntax, including the ambiguous "type"-less case. It
    // refuses to strip TypeScript under node_modules, so those files, which
    // scriptc packages may publish as source, are judged here instead.
    const underNodeModules = /[\\/]node_modules[\\/]/.test(path);
    let loadedFormat = null;
    if (!underNodeModules) {
      const loaded = nextLoad(url, context);
      loadedFormat = typeof loaded?.format === "string" ? loaded.format : null;
      if (loadedFormat !== null && !loadedFormat.endsWith("-typescript")) return loaded;
    }
    let code = stripTypeScriptTypes(source, {
      mode: "transform",
      sourceMap: true,
      sourceUrl: url,
    });
    if (checkedCastRewrite !== null) {
      const rewritten = checkedCastRewrite({ url, code, source });
      if (typeof rewritten === "string") code = rewritten;
    }
    const format =
      loadedFormat !== null
        ? loadedFormat.startsWith("commonjs")
          ? "commonjs"
          : "module"
        : fallbackFormat(path, code);
    if (cache !== null && key !== null)
      writeTransform(transformCachePath(cache, key, format), code);
    return { format, source: code, shortCircuit: true };
  }

  registerHooks({ resolve, load });

  // process.getBuiltinModule runs no hook. Apply the same module check, with
  // the message the runtime raises for a builtin a compiled program cannot
  // serve through this call.
  const getBuiltinModule = process.getBuiltinModule;
  process.getBuiltinModule = function getBuiltinModuleChecked(id) {
    if (typeof id === "string") {
      const name = id.startsWith("node:") ? id.slice(5) : id;
      if (refusals.has(name)) {
        const error = new Error(
          `native builtin '${name}' is not supported through process.getBuiltinModule yet [SC2020]`,
        );
        error.code = "SC2020";
        throw error;
      }
    }
    return getBuiltinModule.call(process, id);
  };
}
