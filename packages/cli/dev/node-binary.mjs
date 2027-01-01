// Finds the Node.js binary `scriptc dev` runs. The pinned release comes from
// an explicit path, an already managed or system copy of the exact version,
// an optional @scriptc/dev-node-<platform> package, or a verified download.
// Users who never run `scriptc dev` download and install nothing.

import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import {
  ensureNodeBinary,
  nodeBinaryVersion,
  prepareNodeCache,
  verifyNodeBinaryFile,
} from "./download.mjs";

function isMusl() {
  if (process.platform !== "linux") return false;
  try {
    const report = process.report?.getReport?.();
    if (report?.header?.glibcVersionRuntime) return false;
    if (report?.sharedObjects?.some((path) => /(?:^|\/)ld-musl-|libc\.musl-/.test(path)))
      return true;
  } catch {
    // Fall through to the loader probe.
  }
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  return existsSync(`/lib/ld-musl-${arch}.so.1`);
}

/** The manifest key for this host, or null when the host is not supported. */
export function nodePlatformKey(platform = process.platform, architecture = process.arch) {
  if (platform === "darwin" && (architecture === "arm64" || architecture === "x64"))
    return `darwin-${architecture}`;
  if (platform === "win32" && architecture === "x64") return "win32-x64";
  if (platform === "linux" && (architecture === "x64" || architecture === "arm64"))
    return `linux-${architecture}-${isMusl() ? "musl" : "gnu"}`;
  return null;
}

function majorOf(version) {
  return Number.parseInt(version.split(".")[0], 10);
}

/** The `node` commands a PATH entry may hold, most native first. */
function pathCandidates(directory) {
  if (process.platform === "win32") {
    const extensions = (process.env["PATHEXT"] ?? ".EXE").split(";");
    return extensions.map((extension) => join(directory, `node${extension.toLowerCase()}`));
  }
  return [join(directory, "node")];
}

/** Finds an executable named `node` on PATH, optionally only one whose
 * version is `exactVersion`. */
async function fromPath(exactVersion) {
  const seen = new Set();
  for (const directory of (process.env["PATH"] ?? "").split(delimiter)) {
    if (directory === "" || seen.has(directory)) continue;
    seen.add(directory);
    for (const candidate of pathCandidates(directory)) {
      if (!existsSync(candidate)) continue;
      try {
        if (!statSync(candidate).isFile()) continue;
      } catch {
        continue;
      }
      const version = await nodeBinaryVersion(candidate);
      if (version === null) continue;
      if (exactVersion === undefined || version === exactVersion)
        return { binary: candidate, version };
    }
  }
  return null;
}

/** An optional package that carries the pinned binary for an air-gapped npm
 * registry. Its package.json names `scriptc.nodeBinary`, relative to the
 * package root; `bin/node` is the default. */
function fromOptionalPackage(projectRoot, platformKey) {
  const name = `@scriptc/dev-node-${platformKey}`;
  let requireFromProject;
  try {
    requireFromProject = createRequire(join(projectRoot, "package.json"));
  } catch {
    return null;
  }
  let manifestPath;
  try {
    manifestPath = requireFromProject.resolve(`${name}/package.json`);
  } catch {
    return null;
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  const binary = join(
    dirname(manifestPath),
    manifest.scriptc?.nodeBinary ?? (process.platform === "win32" ? "bin/node.exe" : "bin/node"),
  );
  return existsSync(binary) ? binary : null;
}

async function verify(binary, { pinned, quiet, log }) {
  const version = await nodeBinaryVersion(binary);
  if (version === null) throw new Error(`${binary} did not run as Node.js`);
  if (majorOf(version) < 24)
    throw new Error(`scriptc dev requires Node.js 24 or newer (got v${version})`);
  if (version !== pinned && !quiet) log(`using Node.js v${version}; scriptc dev pins v${pinned}`);
  return version;
}

/** Resolves the Node.js binary for a run. */
export async function resolveNodeBinary(options) {
  const {
    projectRoot,
    nodeOption,
    env = process.env,
    quiet = false,
    log = () => {},
    cacheRoot,
    manifest,
    allowTestHttp = false,
  } = options;
  const pinned = manifest.nodeVersion;
  const explicit = nodeOption ?? env["SCRIPTC_DEV_NODE"];
  if (explicit !== undefined && explicit !== "" && explicit !== "system") {
    const binary = explicit;
    if (!existsSync(binary)) throw new Error(`--node: ${binary} does not exist`);
    return { binary, version: await verify(binary, { pinned, quiet, log }), source: "explicit" };
  }
  if (explicit === "system") {
    const candidates = [process.execPath];
    const found = await fromPath();
    if (found !== null && found.binary !== process.execPath) candidates.push(found.binary);
    for (const binary of candidates) {
      const version = await nodeBinaryVersion(binary);
      if (version !== null && majorOf(version) >= 24)
        return { binary, version: await verify(binary, { pinned, quiet, log }), source: "system" };
    }
    throw new Error("--node=system: no Node.js 24 or newer was found on PATH");
  }
  const platformKey = nodePlatformKey();
  if (platformKey === null)
    throw new Error(`scriptc dev has no Node.js build for ${process.platform}-${process.arch}`);
  const entry = manifest.platforms[platformKey];
  const cacheRootResolved = cacheRoot;
  let cacheDirectory = null;
  if (entry !== undefined) {
    // Never execute a cached binary to learn its version: verify the pinned
    // size, SHA-256 and ownership first, and only then use it.
    cacheDirectory = prepareNodeCache(cacheRootResolved, pinned, platformKey);
    const cached = join(cacheDirectory, entry.binary);
    if (existsSync(cached)) {
      const verdict = await verifyNodeBinaryFile(cached, entry);
      if (verdict.ok) return { binary: cached, version: pinned, source: "cache" };
      if (verdict.reason === "owner" || verdict.reason === "symlink" || verdict.reason === "file")
        throw new Error(`refusing the cached Node.js at ${cached}: ${verdict.reason}`);
      if (verdict.reason === "pin")
        throw new Error("the pinned Node.js manifest has no binary size and SHA-256");
      try {
        // A damaged cache entry is installed again from the pin.
        rmSync(cached, { force: true });
      } catch {
        // A read-only cache reports the failure when the install is attempted.
      }
    }
  }
  const optional = fromOptionalPackage(projectRoot, platformKey);
  if (optional !== null) {
    if (entry !== undefined) {
      // An optional package carries the same pinned build, so a binary that
      // does not match it is not run.
      const verdict = await verifyNodeBinaryFile(optional, entry);
      if (verdict.ok) return { binary: optional, version: pinned, source: "package" };
    } else {
      return {
        binary: optional,
        version: await verify(optional, { pinned, quiet, log }),
        source: "package",
      };
    }
  }
  const system = await fromPath(pinned);
  if (system !== null) return { ...system, source: "system" };
  if (entry === undefined)
    throw new Error(
      `scriptc dev has no official Node.js v${pinned} build for ${platformKey}; install one with your package manager and pass --node <path> or set SCRIPTC_DEV_NODE`,
    );
  if (!quiet)
    log(
      `fetching Node.js v${pinned} (${Math.round(entry.sizeBytes / 1_000_000)} MB) into ${cacheDirectory}`,
    );
  const binary = await ensureNodeBinary({
    version: pinned,
    platformKey,
    entry,
    cacheRoot: cacheRootResolved,
    mirrorBase: env["SCRIPTC_NODE_MIRROR"],
    allowTestHttp,
  });
  return { binary, version: await verify(binary, { pinned, quiet, log }), source: "download" };
}
