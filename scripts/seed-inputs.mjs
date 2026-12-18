/* The files whose contents decide a bootstrap seed's executable outputs.
 *
 * A seed records the SHA-256 of every file in this set, and every consumer
 * recomputes the set from its own checkout before using the seed. A seed
 * built with different build, compiler, runtime or toolchain sources is
 * therefore rejected instead of run. The build and staging scripts come from
 * the entry points' import graph, not a hand-maintained list, so a newly
 * imported helper is part of the identity without anyone remembering to add
 * it; the compiler and runtime packages the seed's executable is made from
 * are named as trees, because their sources are lowered and linked rather
 * than imported by the build script. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

/** The entry points whose code produces or stages a seed's executable outputs. */
export const seedEntryPoints = ["scripts/bootstrap-seed.mjs", "scripts/build-native-cli.mts"];

/** The repository trees a seed's executable is compiled from. Their build
 * products (`dist`, `artifacts`, `bin`, caches) are outputs of the run, not
 * inputs: a run that has not built them yet must compute the same identity as
 * one that has. */
export const seedInputTrees = [
  "packages/compiler/src",
  "packages/compiler/native",
  "packages/compiler/ambient",
  "packages/compiler/shims",
  "packages/runtime/src",
  "packages/runtime/vendor",
  "packages/runtime-linux-x64-gnu",
  "packages/runtime-pack-common",
  "native/llvm-codegen",
  "packages/llvm-linux-x64-gnu",
  "packages/cli/src",
];

/** Individual files outside the trees: package identities, the pinned
 * toolchain digests, the Node version, and the dependency lockfile. */
export const seedInputNamedFiles = [
  "packages/compiler/package.json",
  "packages/runtime/package.json",
  "packages/cli/package.json",
  "scripts/toolchain.sha256",
  ".node-version",
  "pnpm-lock.yaml",
  // The workspace and the TypeScript settings the compiler build is emitted
  // with: a stale tsconfig changes the built compiler without changing any
  // source file the walk above covers.
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "packages/compiler/tsconfig.json",
  "packages/cli/tsconfig.json",
];

/** Directory names a tree walk does not descend into: build products and
 * installed dependencies. */
const OUTPUT_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "artifacts",
  "bin",
  ".cache",
  ".scriptc",
]);
/** Build products written at a package root. */
const OUTPUT_FILES = new Set(["runtime-pack.json"]);

// `import ... from "..."`, `export ... from "..."`, side-effect `import "..."`, and `import("...")`.
const specifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

function resolveRelative(fromFile, path) {
  if (!path.startsWith(".")) return undefined;
  const base = resolve(dirname(fromFile), path);
  const candidates = [base];
  // TypeScript sources are imported by their emitted `.js` or `.mjs` name.
  if (/\.(mjs|js)$/.test(base))
    candidates.push(base.replace(/\.(mjs|js)$/, ".mts"), base.replace(/\.(mjs|js)$/, ".ts"));
  candidates.push(`${base}.ts`, `${base}.mts`, `${base}.mjs`, `${base}.js`);
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile());
}

/** The repository-relative files in the seed build scripts' import graph,
 * sorted. */
export function seedInputFiles(repoRoot = root, entries = seedEntryPoints) {
  const files = new Set();
  const pending = entries.map((entry) => join(repoRoot, entry));
  while (pending.length > 0) {
    const file = pending.pop();
    const path = relative(repoRoot, file).split(sep).join("/");
    if (files.has(path)) continue;
    files.add(path);
    for (const match of readFileSync(file, "utf8").matchAll(specifier)) {
      const resolved = resolveRelative(file, match[1]);
      if (resolved === undefined) continue;
      const resolvedPath = relative(repoRoot, resolved).split(sep).join("/");
      if (resolvedPath.startsWith("scripts/") || resolvedPath.startsWith("native/"))
        pending.push(resolved);
    }
  }
  return [...files].sort();
}

function addTree(repoRoot, path, files) {
  const absolute = join(repoRoot, path);
  if (!existsSync(absolute)) return;
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = path + "/" + entry.name;
    if (entry.isDirectory()) {
      if (!OUTPUT_DIRECTORIES.has(entry.name)) addTree(repoRoot, child, files);
    } else if (entry.isFile() && !OUTPUT_FILES.has(entry.name)) files.add(child);
  }
}

/** Every repository-relative file a seed's executable is built from, sorted. */
export function completeSeedInputFiles(repoRoot = root) {
  const files = new Set(seedInputFiles(repoRoot));
  for (const tree of seedInputTrees) addTree(repoRoot, tree, files);
  for (const path of seedInputNamedFiles) if (existsSync(join(repoRoot, path))) files.add(path);
  return [...files].sort();
}

function hashFiles(repoRoot, paths) {
  return Object.fromEntries(
    paths.map((path) => [
      path,
      createHash("sha256")
        .update(readFileSync(join(repoRoot, path)))
        .digest("hex"),
    ]),
  );
}

/** The build and staging scripts' files and SHA-256 digests, keyed by
 * repository-relative path. */
export function seedInputHashes(repoRoot = root, entries = seedEntryPoints) {
  return hashFiles(repoRoot, seedInputFiles(repoRoot, entries));
}

/** Every file a seed's executable is built from, and its SHA-256 digest. This
 * is the identity a seed records and verifies. */
export function completeSeedInputHashes(repoRoot = root) {
  return hashFiles(repoRoot, completeSeedInputFiles(repoRoot));
}
