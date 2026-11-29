import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { invalidateTrackedFilesystem } from "./input-tracker.js";
import { sourceImportsOfFile } from "./module-syntax.js";
import type { SourceFile } from "./ts7/ast-types.js";
import type { Ts7SourceKind } from "./ts7/source-parser.js";
import { resolveExports, resolveRelativeModule } from "./resolve.js";
import { packageNameOfSpecifier as packageNameOf } from "./workspace-registry.js";
import type {
  ProvenancePackageSource,
  ProvenancePublishedImport,
  ProvenanceSources,
} from "./provenance-registry.js";

export type ProvenanceParser = (path: string, source: string, kind: Ts7SourceKind) => SourceFile;

// The scriptc condition is part of the import world: the published file
// scriptc compiles is the one its own condition selects, so the source map
// follows that branch.
const NODE_IMPORT_CONDITIONS = new Set(["import", "node", "default", "scriptc"]);

const NODE_BUILTINS = new Set(builtinModules);

/** Hard cap on packages one compile will source-map (prototype guard). */
const MAX_PACKAGES = 16;

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/* ── the bare-import prescan ─────────────────────────────────────────────
 * The provenance pipeline runs BEFORE the program loads (tsgo needs the
 * "paths" mapping at creation), so the bare specifiers come from a light
 * parse walk of the entry's RELATIVE import closure — the same specifier
 * collection shapes npm.ts scans embedded modules with, over the shared
 * native TypeScript syntax service. */

function moduleSpecifiersLite(
  source: string,
  fileName: string,
  parseSourceFile: ProvenanceParser,
): { spec: string; typeOnly: boolean }[] {
  return sourceImportsOfFile(parseSourceFile(fileName, source, "ts"));
}

/** Every bare (non-relative, non-builtin, non-"#") specifier the relative
 * closure of `roots` imports, in first-encounter order. A type-only import
 * is included (its declarations still have to resolve); `published` records
 * which of them Node loads at run time. */
function bareImportsOf(
  roots: readonly string[],
  parseSourceFile: ProvenanceParser,
  /** Receives every bare specifier these files import, and whether it is a
   * run-time (value) import; see ProvenanceSources.published. */
  published: Map<string, boolean> | null = null,
): string[] {
  const seenFiles = new Set<string>();
  const bare: string[] = [];
  const bareSeen = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = resolve(queue.shift()!);
    if (seenFiles.has(file)) continue;
    seenFiles.add(file);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const { spec, typeOnly } of moduleSpecifiersLite(text, file, parseSourceFile)) {
      // Type-only specifiers are collected too: their declarations still
      // have to resolve (a mapped source's `import type { X } from "pkg"`
      // checks X, and a dependency's declaration is what supplies it). Only
      // the value ones name an implementation Node loads, and only a bare
      // one names a package.
      if (spec.startsWith("./") || spec.startsWith("../")) {
        const dep = resolveRelativeModule(file, spec);
        if (dep !== null && !dep.endsWith(".json") && !dep.endsWith(".d.ts")) queue.push(dep);
        continue;
      }
      if (spec.startsWith("#") || spec.startsWith("node:")) continue;
      if (NODE_BUILTINS.has(packageNameOf(spec))) continue;
      if (published !== null) published.set(spec, (published.get(spec) ?? false) || !typeOnly);
      if (!bareSeen.has(spec)) {
        bareSeen.add(spec);
        bare.push(spec);
      }
    }
  }
  return bare;
}

/* ── installed-package lookup (name/version/published entry) ──────────── */

interface InstalledPackage {
  dir: string;
  name: string;
  version: string;
  pkgJson: Record<string, unknown>;
}

/** node_modules/<name> walking up from `fromDir`, realpath-free (the
 * published package.json is all this needs). */
function findInstalled(fromDir: string, name: string): InstalledPackage | null {
  for (let dir = fromDir; ;) {
    const candidate = join(dir, "node_modules", name);
    const pkgJson = readJson(join(candidate, "package.json"));
    if (pkgJson !== null && typeof pkgJson["version"] === "string") {
      return {
        dir: candidate,
        name: typeof pkgJson["name"] === "string" ? pkgJson["name"] : name,
        version: pkgJson["version"],
        pkgJson,
      };
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/* ── a mapped source's own dependencies ───────────────────────────────── */

/** The conditions a declaration lookup asks for, "types" first. */
const TYPES_CONDITIONS = new Set(["types", "import", "node", "default", "scriptc"]);

function mangleTypesName(name: string): string {
  return name.startsWith("@") ? name.slice(1).replace("/", "__") : name;
}

function isDeclarationFile(path: string): boolean {
  return /\.d\.(?:ts|mts|cts)$/.test(path);
}

/** The declaration twins of a published JavaScript target. */
function declarationTwinCandidates(target: string): string[] {
  const out: string[] = [];
  const rewritten = target
    .replace(/\.js$/, ".d.ts")
    .replace(/\.mjs$/, ".d.mts")
    .replace(/\.cjs$/, ".d.cts");
  out.push(rewritten);
  out.push(join(target, "index.d.ts"));
  return out;
}

/** The declaration file the driver's installed copy of `spec` publishes, or
 * null when it ships no declarations. */
function dependencyDeclarationOf(installed: InstalledPackage, spec: string): string | null {
  const nameLen = spec.startsWith("@") ? 2 : 1;
  const parts = spec.split("/");
  const subpath = parts.length === nameLen ? "." : `./${parts.slice(nameLen).join("/")}`;
  const exportsField = installed.pkgJson["exports"];
  if (exportsField !== undefined) {
    const rel = resolveExports(exportsField, subpath, TYPES_CONDITIONS);
    if (typeof rel === "string") {
      const abs = join(installed.dir, rel);
      if (isFile(abs) && isDeclarationFile(abs)) return abs;
      for (const candidate of declarationTwinCandidates(abs))
        if (isFile(candidate)) return candidate;
    }
  }
  if (subpath === ".") {
    for (const field of ["types", "typings"]) {
      const value = installed.pkgJson[field];
      if (typeof value === "string" && value !== "") {
        const abs = join(installed.dir, value);
        if (isFile(abs)) return abs;
      }
    }
    // The @types companion package.
    const typesPkg = findInstalled(
      dirname(installed.dir),
      `@types/${mangleTypesName(installed.name)}`,
    );
    if (typesPkg !== null) {
      for (const field of ["types", "typings"]) {
        const value = typesPkg.pkgJson[field];
        if (typeof value === "string" && value !== "") {
          const abs = join(typesPkg.dir, value);
          if (isFile(abs)) return abs;
        }
      }
      const index = join(typesPkg.dir, "index.d.ts");
      if (isFile(index)) return index;
    }
  }
  return null;
}

/** The nearest tsconfig at or above `dir`, or null. */
function nearestTsconfig(dir: string): string | null {
  for (let current = dir; ;) {
    const configFile = join(current, "tsconfig.json");
    if (isFile(configFile)) return configFile;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function tsconfigJson(configFile: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(readFileSync(configFile, "utf8")));
  } catch {
    return null;
  }
  return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
}

function configInPackage(pkgDir: string, sub: string): string | null {
  const pkgJson = readJson(join(pkgDir, "package.json"));
  if (pkgJson === null) return null;
  const candidates =
    sub === ""
      ? [
          "tsconfig.json",
          typeof pkgJson["tsconfig"] === "string" ? pkgJson["tsconfig"] : "index.json",
        ]
      : [sub, `${sub}.json`, join(sub, "tsconfig.json")];
  for (const candidate of candidates) {
    const file = join(pkgDir, candidate);
    if (isFile(file)) return file;
  }
  return null;
}

/** A workspace package's config by NAME, at depth two under `root`: the
 * fetched tree is not installed, so a package's `extends` names a sibling
 * workspace package the tree itself carries (ai's @vercel/ai-tsconfig). */
function workspaceConfig(root: string, pkgName: string, sub: string): string | null {
  let groups: string[];
  try {
    groups = readdirSync(root);
  } catch {
    return null;
  }
  for (const group of groups) {
    if (group === "node_modules" || group.startsWith(".")) continue;
    const groupDir = join(root, group);
    if (!isDirectory(groupDir)) continue;
    let children: string[];
    try {
      children = readdirSync(groupDir);
    } catch {
      continue;
    }
    for (const child of children) {
      const pkgDir = join(groupDir, child);
      if (!isDirectory(pkgDir)) continue;
      const pkgJson = readJson(join(pkgDir, "package.json"));
      if (pkgJson?.["name"] !== pkgName) continue;
      const found = configInPackage(pkgDir, sub);
      if (found !== null) return found;
    }
  }
  return null;
}

/** The files a tsconfig `extends` names. */
function extendsTargets(configFile: string, name: string): string[] {
  if (name.startsWith(".") || name.startsWith("/")) {
    const direct = resolve(dirname(configFile), name);
    for (const candidate of [direct, `${direct}.json`, join(direct, "tsconfig.json")])
      if (isFile(candidate)) return [candidate];
    return [];
  }
  const pkgName = name.startsWith("@")
    ? name.split("/").slice(0, 2).join("/")
    : name.split("/")[0]!;
  const sub = name === pkgName ? "" : name.slice(pkgName.length + 1);
  for (let dir = dirname(configFile); ;) {
    const installed = configInPackage(join(dir, "node_modules", pkgName), sub);
    if (installed !== null) return [installed];
    const inTree = workspaceConfig(dir, pkgName, sub);
    if (inTree !== null) return [inTree];
    const parent = dirname(dir);
    if (parent === dir) return [];
    dir = parent;
  }
}

/** The "lib" entries `configFile` checks with, through its `extends` chain: a
 * config's own "lib" replaces the inherited set, as in tsc. */
function tsconfigLibs(configFile: string, seen: Set<string>): string[] {
  if (seen.has(configFile) || seen.size > 8) return [];
  seen.add(configFile);
  const json = tsconfigJson(configFile);
  if (json === null) return [];
  const options = json["compilerOptions"];
  const lib = (options as { lib?: unknown } | undefined)?.lib;
  if (Array.isArray(lib))
    return lib.filter((entry): entry is string => typeof entry === "string").map(libFileName);
  const extendsField = json["extends"];
  const parents =
    typeof extendsField === "string"
      ? [extendsField]
      : Array.isArray(extendsField)
        ? extendsField.filter((entry): entry is string => typeof entry === "string")
        : [];
  const inherited = new Set<string>();
  for (const parent of parents) {
    for (const parentFile of extendsTargets(configFile, parent)) {
      for (const entry of tsconfigLibs(parentFile, seen)) inherited.add(entry);
    }
  }
  return [...inherited];
}

/** The "lib" entries of the nearest tsconfig at or above `dir`, or []. */
function packageTsconfigLibs(dir: string): string[] {
  const configFile = nearestTsconfig(dir);
  return configFile === null ? [] : tsconfigLibs(configFile, new Set());
}

/** "dom.iterable" → "DOM.Iterable", "esnext" → "ESNext". */
function libFileName(name: string): string {
  return name
    .split(".")
    .map((part) =>
      part.toLowerCase() === "dom" || part.toLowerCase() === "scripthost"
        ? part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
        : part.toLowerCase().startsWith("es")
          ? "ES" + part.slice(2).toUpperCase()
          : part,
    )
    .join(".");
}

/** Comments and trailing commas removed, enough for a tsconfig's "lib". */
function stripJsonComments(text: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote !== "") {
      out += ch;
      if (ch === "\\") out += text[++i] ?? "";
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

/* ── attestation → {repo, commit} ──────────────────────────────────────── */

interface Attested {
  repo: string;
  commit: string;
}

/** GET the npm attestation set and extract the SLSA provenance
 * predicate's resolved source dependency. Throws with a one-line reason
 * on every failure shape (no attestation, network, malformed). */
async function fetchAttestation(name: string, version: string): Promise<Attested> {
  const url = `https://registry.npmjs.org/-/npm/v1/attestations/${encodeURIComponent(`${name}@${version}`).replace(/%40/g, "@").replace(/%2F/gi, "/")}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (res.status === 404) throw new Error("no provenance attestation published");
  if (!res.ok) throw new Error(`attestation fetch failed (HTTP ${res.status})`);
  const body = (await res.json()) as {
    attestations?: { predicateType?: string; bundle?: { dsseEnvelope?: { payload?: string } } }[];
  };
  for (const att of body.attestations ?? []) {
    if (!att.predicateType?.startsWith("https://slsa.dev/provenance")) continue;
    const payload = att.bundle?.dsseEnvelope?.payload;
    if (payload === undefined) continue;
    const stmt = JSON.parse(Buffer.from(payload, "base64").toString("utf8")) as {
      predicate?: {
        buildDefinition?: {
          resolvedDependencies?: { uri?: string; digest?: { gitCommit?: string } }[];
        };
      };
    };
    for (const dep of stmt.predicate?.buildDefinition?.resolvedDependencies ?? []) {
      const commit = dep.digest?.gitCommit;
      if (typeof commit === "string" && commit !== "" && typeof dep.uri === "string") {
        return { repo: dep.uri, commit };
      }
    }
  }
  throw new Error("attestation set carries no SLSA provenance predicate");
}

/* ── source fetch (content-addressed by the attested commit) ──────────── */

function cacheRoot(): string {
  return (
    process.env["SCRIPTC_PROVENANCE_CACHE"] ?? join(homedir(), ".cache", "scriptc", "provenance")
  );
}

/** The cached source tree for an attested commit, fetching it once from
 * codeload (github repos only in the prototype). Returns the tree root. */
async function fetchSourceTree(repo: string, commit: string): Promise<string> {
  const dest = join(cacheRoot(), commit);
  if (isDirectory(dest)) return dest;
  const m = /github\.com\/([^/]+)\/([^/@#]+)/.exec(repo);
  if (m === null) throw new Error(`source repository is not a github URL (${repo})`);
  const url = `https://codeload.github.com/${m[1]}/${m[2]}/tar.gz/${commit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`source fetch failed (HTTP ${res.status} for ${url})`);
  const bytes = Buffer.from(await res.arrayBuffer());
  mkdirSync(cacheRoot(), { recursive: true });
  const tmp = mkdtempSync(join(tmpdir(), "scriptc-provenance-"));
  try {
    const tarball = join(tmp, "src.tgz");
    writeFileSync(tarball, bytes);
    const extractDir = join(tmp, "tree");
    mkdirSync(extractDir);
    execFileSync("tar", ["-xzf", tarball, "-C", extractDir, "--strip-components=1"]);
    try {
      renameSync(extractDir, dest);
    } catch {
      // A parallel compile won the rename — its tree is the same content.
      if (!isDirectory(dest)) throw new Error("source cache rename failed");
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  // The tree appeared under this compile: anything it probed as missing
  // before the extraction answers again from disk.
  invalidateTrackedFilesystem();
  return dest;
}

/* ── package dir + source-entry mapping ────────────────────────────────── */

/** The directory inside `tree` whose package.json names `name`: the root,
 * then the conventional monorepo layouts, then a bounded scan. */
function locatePackageDir(tree: string, name: string): string | null {
  const nameOf = (dir: string): string | null => {
    const pkg = readJson(join(dir, "package.json"));
    return pkg !== null && typeof pkg["name"] === "string" ? pkg["name"] : null;
  };
  if (nameOf(tree) === name) return tree;
  const bare = name.startsWith("@") ? name.split("/")[1]! : name;
  const candidates = [
    join(tree, "packages", bare),
    join(tree, "packages", name),
    join(tree, "packages", name.replace("@", "").replace("/", "-")),
    join(tree, "packages", `babel-${bare}`),
  ];
  for (const c of candidates) {
    if (nameOf(c) === name) return c;
  }
  // Bounded breadth-first scan (depth ≤ 3, node_modules/.git skipped).
  const queue: { dir: string; depth: number }[] = [{ dir: tree, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!;
    if (depth > 0 && nameOf(dir) === name) return dir;
    if (depth >= 3) continue;
    let entries: string[];
    try {
      entries = readdirSync(dir)
        .filter((entry) => isDirectory(join(dir, entry)))
        .sort();
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e === "node_modules" || e.startsWith(".")) continue;
      queue.push({ dir: join(dir, e), depth: depth + 1 });
    }
  }
  return null;
}

/** The published dist target for `subpath` — "exports" with the import
 * condition, else module/main/types fields (root subpath only). */
function publishedTargetOf(pkgJson: Record<string, unknown>, subpath: string): string | null {
  if (pkgJson["exports"] !== undefined) {
    return resolveExports(pkgJson["exports"], subpath, NODE_IMPORT_CONDITIONS);
  }
  if (subpath !== ".") return subpath;
  for (const field of ["module", "main", "types"]) {
    const v = pkgJson[field];
    if (typeof v === "string" && v !== "") return v;
  }
  return "index.js";
}

/** dist target → source file, heuristically: the built path's leading
 * dist/lib/build segment rewrites to src (or drops), an esm/cjs/dts flavor
 * segment is skipped for a shared TypeScript source tree, extensions
 * rewrite to TypeScript twins, and the root entry falls back to the
 * conventional src/index.ts homes. First existing candidate wins. */
function mapEntryToSource(pkgDir: string, target: string, subpath: string): string | null {
  const rel = target.replace(/^\.\//, "");
  const stems = new Set<string>([rel]);
  const distRe = /^(dist|lib|build|out|output|dist-node|dist-src)\//;
  if (distRe.test(rel)) {
    const withoutDist = rel.replace(distRe, "");
    if (/^(esm|cjs|dts)\//.test(withoutDist)) {
      stems.add(`src/${withoutDist.replace(/^(esm|cjs|dts)\//, "")}`);
    }
    stems.add(rel.replace(distRe, "src/"));
    stems.add(withoutDist);
  } else {
    stems.add(`src/${rel}`);
  }
  const candidates: string[] = [];
  for (const stem of stems) {
    const base = stem.replace(/\.d\.(ts|mts|cts)$/, ".$1").replace(/\.(js|mjs|cjs)$/, "");
    if (/\.(ts|tsx|mts|cts)$/.test(base)) candidates.push(base);
    else {
      candidates.push(`${base}.ts`, `${base}.mts`, `${base}.cts`, `${base}.tsx`);
      candidates.push(join(base, "index.ts"));
    }
  }
  if (subpath === ".") {
    candidates.push("src/index.ts", "src/index.mts", "index.ts", "src/index.tsx");
  }
  for (const c of candidates) {
    const abs = join(pkgDir, c);
    if (isFile(abs)) return abs;
  }
  return null;
}

/* ── the pipeline ─────────────────────────────────────────────────────── */

interface ManifestEntry {
  dir: string;
  commit?: string;
  repo?: string;
}

function readManifest(): Map<string, ManifestEntry> {
  const path = process.env["SCRIPTC_PROVENANCE_MANIFEST"];
  const out = new Map<string, ManifestEntry>();
  if (path === undefined || path === "") return out;
  const manifest = readJson(resolve(path));
  const packages = manifest?.["packages"];
  if (packages === null || typeof packages !== "object") return out;
  for (const [name, raw] of Object.entries(packages as Record<string, unknown>)) {
    if (raw === null || typeof raw !== "object") continue;
    const e = raw as { dir?: unknown; commit?: unknown; repo?: unknown };
    if (typeof e.dir !== "string") continue;
    const dir = isAbsolute(e.dir) ? e.dir : resolve(dirname(resolve(path)), e.dir);
    out.set(name, {
      dir,
      ...(typeof e.commit === "string" ? { commit: e.commit } : {}),
      ...(typeof e.repo === "string" ? { repo: e.repo } : {}),
    });
  }
  return out;
}

export async function resolveProvenanceSourcesWithParser(
  entryPath: string,
  parseSourceFile: ProvenanceParser,
): Promise<ProvenanceSources> {
  const entry = resolve(entryPath);
  const manifest = readManifest();
  const packages: ProvenancePackageSource[] = [];
  const notes: string[] = [];
  /** package name → mapped package (or null after a noted failure). */
  const processed = new Map<string, ProvenancePackageSource | null>();
  /** Bare specifiers the mapped packages' own sources import. */
  const dependencySpecifiers = new Set<string>();
  /** The same list, with whether each import is a run-time one. */
  const publishedSpecifiers = new Map<string, boolean>();
  /** The mapped packages' own tsconfig "lib" entries. */
  const libs = new Set<string>();

  /** All specifiers seen so far, grouped by package name. */
  const specifiersByPackage = new Map<string, Set<string>>();
  const enqueue = (specs: readonly string[]): string[] => {
    const newNames: string[] = [];
    for (const spec of specs) {
      const name = packageNameOf(spec);
      let set = specifiersByPackage.get(name);
      if (set === undefined) {
        specifiersByPackage.set(name, (set = new Set()));
        newNames.push(name);
      }
      set.add(spec);
    }
    return newNames;
  };

  const mapOne = async (name: string): Promise<void> => {
    if (processed.has(name)) return;
    if (processed.size >= MAX_PACKAGES) {
      processed.set(name, null);
      notes.push(
        `${name}: skipped — provenance package limit (${MAX_PACKAGES}) reached; published package resolution used`,
      );
      return;
    }
    processed.set(name, null); // claimed; overwritten on success
    const installed = findInstalled(dirname(entry), name);
    if (installed === null) {
      notes.push(
        `${name}: not installed under the entry's node_modules; published package resolution used`,
      );
      return;
    }
    let dir: string;
    let repo: string;
    let commit: string;
    const seeded = manifest.get(name);
    try {
      if (seeded !== undefined) {
        dir = seeded.dir;
        repo = seeded.repo ?? "(manifest)";
        commit = seeded.commit ?? "(manifest)";
        if (!isDirectory(dir)) throw new Error(`manifest dir does not exist (${dir})`);
      } else {
        const attested = await fetchAttestation(installed.name, installed.version);
        repo = attested.repo;
        commit = attested.commit;
        const tree = await fetchSourceTree(repo, commit);
        const located = locatePackageDir(tree, installed.name);
        if (located === null) {
          throw new Error(`package directory not found inside the attested source tree (${tree})`);
        }
        dir = located;
      }
      const entries: Record<string, string> = {};
      for (const spec of specifiersByPackage.get(name) ?? new Set<string>()) {
        const parts = spec.split("/");
        const nameLen = spec.startsWith("@") ? 2 : 1;
        const subpath = parts.length === nameLen ? "." : `./${parts.slice(nameLen).join("/")}`;
        const target = publishedTargetOf(installed.pkgJson, subpath);
        const source = target === null ? null : mapEntryToSource(dir, target, subpath);
        if (source === null) {
          notes.push(
            `${name}@${installed.version}: no source mapping for '${spec}' (published target: ${target ?? "unexported"}); published package resolution used`,
          );
          continue;
        }
        entries[spec] = source;
      }
      if (Object.keys(entries).length === 0) return;
      const srcPkg = readJson(join(dir, "package.json"));
      const sourceVersion = typeof srcPkg?.["version"] === "string" ? srcPkg["version"] : undefined;
      const pkg: ProvenancePackageSource = {
        name: installed.name,
        version: installed.version,
        ...(sourceVersion !== undefined && sourceVersion !== installed.version
          ? { sourceVersion }
          : {}),
        repo,
        commit,
        dir,
        entries,
      };
      if (pkg.sourceVersion !== undefined) {
        notes.push(
          `${name}: source tree's package.json says ${pkg.sourceVersion}, installed is ${installed.version} (release tooling that bumps at publish) — the behavior differential is the check`,
        );
      }
      packages.push(pkg);
      processed.set(name, pkg);
      // One transitive round: the mapped source's own bare imports try
      // the pipeline too (versions resolve from the DRIVER's tree — a
      // prototype heuristic; production wants the package's lockfile).
      const sourceImports = bareImportsOf(
        Object.values(entries),
        parseSourceFile,
        publishedSpecifiers,
      );
      for (const spec of sourceImports) dependencySpecifiers.add(spec);
      for (const lib of packageTsconfigLibs(dir)) libs.add(lib);
      const inner = enqueue(sourceImports);
      for (const n of inner) await mapOne(n);
    } catch (e) {
      notes.push(
        `${name}@${installed.version}: ${e instanceof Error ? e.message : String(e)}; published package resolution used`,
      );
    }
  };

  for (const name of enqueue(bareImportsOf([entry], parseSourceFile))) {
    await mapOne(name);
  }
  // A mapped source's own dependencies (not source-mapped packages) are
  // checked against the app's installed declarations, not the fetched
  // tree's node_modules, which is not installed.
  const dependencies: Record<string, string> = {};
  const mappedSpecifiers = new Set<string>();
  for (const pkg of packages)
    for (const spec of Object.keys(pkg.entries)) mappedSpecifiers.add(spec);
  for (const spec of dependencySpecifiers) {
    if (mappedSpecifiers.has(spec)) continue;
    const name = packageNameOf(spec);
    if (name.startsWith("node:") || NODE_BUILTINS.has(name)) continue;
    const installed = findInstalled(dirname(entry), name);
    if (installed === null) {
      notes.push(
        `${spec}: a mapped source imports it; it is not installed under the app, so the import stays untyped`,
      );
      continue;
    }
    const declaration = dependencyDeclarationOf(installed, spec);
    if (declaration === null) {
      notes.push(
        `${installed.name}@${installed.version}: no declaration file for '${spec}'; a mapped source's import stays untyped`,
      );
      continue;
    }
    dependencies[spec] = declaration;
  }
  // The imports that stayed on published JavaScript: the --strict lane
  // compiles their packages from the shipped code (a package the
  // declaration mapping could not answer included — its values report as
  // untyped, which is the finding that lane exists to surface). A type-only
  // import names no implementation Node loads, but a value can still be
  // typed by its declarations, so the package is listed with that kind.
  const published: ProvenancePublishedImport[] = [];
  for (const [spec, value] of publishedSpecifiers) {
    if (mappedSpecifiers.has(spec)) continue;
    const name = packageNameOf(spec);
    if (name.startsWith("node:") || NODE_BUILTINS.has(name)) continue;
    published.push({ specifier: spec, typeOnly: !value });
  }
  return { packages, dependencies, libs: [...libs], published, entry, notes };
}
