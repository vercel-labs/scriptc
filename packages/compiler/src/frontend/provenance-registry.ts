import { packageNameOfSpecifier } from "./workspace-registry.js";

export interface ProvenancePackageSource {
  /** Package name ("cookie"). */
  name: string;
  /** The INSTALLED published version the attestation was fetched for. */
  version: string;
  /** The version field of the source tree's package.json, when it
   * disagrees with `version` (release tooling that bumps at publish —
   * babel's shape). Informational; the differential is the real check. */
  sourceVersion?: string;
  /** The attested source repository (https URL). */
  repo: string;
  /** The attested gitCommit digest — the content address of the cached
   * source tree. */
  commit: string;
  /** Absolute path of the package's directory inside the cached source
   * tree (== the tree root except in monorepos). */
  dir: string;
  /** specifier → absolute mapped source file ("cookie" → …/src/index.ts). */
  entries: Record<string, string>;
}

/** A bare specifier a mapped source imports that is not source-mapped: its
 * package stays on published JavaScript. */
export interface ProvenancePublishedImport {
  specifier: string;
  /** `import type`/`export type` only. Node loads nothing for it, so a
   * missing implementation is not an error; when one exists it compiles
   * because a value can be typed by the declaration (`createRequire(...)
   * as Undici`). */
  typeOnly: boolean;
}

export interface ProvenanceSources {
  /** Successfully source-mapped packages, driver-import order. */
  packages: ProvenancePackageSource[];

  /** Bare specifiers a mapped package's source imports but that are not
   * source-mapped, with the driver's installed DECLARATION file for each:
   * the dependency tree is checked against the app's installed packages. */
  dependencies?: Record<string, string>;

  /** The "lib" entries the mapped packages' own tsconfigs name, normalized
   * to the lib file names the checker takes ("DOM", "DOM.Iterable"). */
  libs?: readonly string[];

  /** Bare specifiers a mapped source imports that stayed on published
   * package resolution (no attested source mapping), in first-encounter
   * order. Under `--strict` the build compiles these packages from their
   * shipped JavaScript (the resolution order a Node island would otherwise
   * answer, which strict refuses); an ordinary build leaves them to
   * package resolution. */
  published?: readonly ProvenancePublishedImport[];

  /** The app's entry file (absolute). A mapped source lives inside its
   * attested tree, which has no installed node_modules: the published
   * packages it imports resolve in the app's realm — the same realm the
   * declaration mapping (`dependencies`) reads. */
  entry?: string;

  notes: string[];
}

interface RegistryState {
  bySpecifier: Map<string, string>;
  byDependency: Map<string, string>;
  /** Published specifier → whether it is a run-time (value) import. */
  published: Map<string, boolean>;
  /** Published specifier → the shipped-JavaScript entry the strict lane
   * compiles for it, for specifiers whose package ships no declarations. */
  implementations: Map<string, string>;
  /** `--strict`: the lane that compiles those packages (see
   * setProvenanceStrict). */
  strict: boolean;
  packageDirs: string[];
  sources: ProvenanceSources;
}

let state: RegistryState | null = null;

/** Installs the resolved provenance sources for the current compile.
 * Passing null (or an empty set) clears the registry. */
export function setProvenanceSources(sources: ProvenanceSources | null): void {
  if (sources === null || sources.packages.length === 0) {
    state =
      sources === null
        ? null
        : {
            bySpecifier: new Map(),
            byDependency: new Map(),
            published: new Map(),
            implementations: new Map(),
            strict: false,
            packageDirs: [],
            sources,
          };
    return;
  }
  const bySpecifier = new Map<string, string>();
  const byDependency = new Map<string, string>();
  const packageDirs: string[] = [];
  for (const pkg of sources.packages) {
    packageDirs.push(pkg.dir.endsWith("/") ? pkg.dir : `${pkg.dir}/`);
    for (const [spec, file] of Object.entries(pkg.entries)) {
      bySpecifier.set(spec, file);
    }
  }
  for (const [spec, file] of Object.entries(sources.dependencies ?? {})) {
    if (!bySpecifier.has(spec)) byDependency.set(spec, file);
  }
  const published = new Map<string, boolean>();
  for (const entry of sources.published ?? []) {
    if (bySpecifier.has(entry.specifier)) continue;
    published.set(entry.specifier, (published.get(entry.specifier) ?? false) || !entry.typeOnly);
  }
  state = {
    bySpecifier,
    byDependency,
    published,
    implementations: new Map(),
    strict: false,
    packageDirs,
    sources,
  };
}

/** The active sources (for reports), or null when the flag is off. */
export function provenanceSources(): ProvenanceSources | null {
  return state?.sources ?? null;
}

/** The mapped source entry for a bare specifier, or null. */
export function provenanceEntryFor(specifier: string): string | null {
  return state?.bySpecifier.get(specifier) ?? null;
}

/** True when any provenance package is registered. */
export function provenanceActive(): boolean {
  return state !== null && state.bySpecifier.size > 0;
}

/** True when `fileName` lives inside a registered package's source tree —
 * the gate for the third-party-source policies (the pure-annotated
 * dead-const elision, the per-file statement attribution). */
export function isProvenanceSourceFile(fileName: string): boolean {
  if (state === null) return false;
  for (const dir of state.packageDirs) {
    if (fileName.startsWith(dir)) return true;
  }
  return false;
}

/** tsconfig "paths" for the registered entries — loadProgram feeds these
 * to tsgo so the checker resolves registered bare specifiers to the same
 * source files the preflight resolver answers. */
export function provenancePaths(): Record<string, string[]> | null {
  if (state === null || state.bySpecifier.size === 0) return null;
  const paths: Record<string, string[]> = {};
  for (const [spec, file] of state.bySpecifier) paths[spec] = [file];
  // A mapped source's own dependencies (not source-mapped) resolve to the
  // driver's installed declarations.
  for (const [spec, file] of state.byDependency) paths[spec] = [file];
  // A published dependency with no declarations of its own resolves to the
  // shipped JavaScript the strict lane compiles for it (a declaration
  // mapping, when one exists, wins).
  for (const [spec, file] of state.implementations) {
    if (paths[spec] === undefined) paths[spec] = [file];
  }
  return paths;
}

/** The "lib" entries the mapped packages' own tsconfigs name. */
export function provenanceLibs(): readonly string[] {
  return state?.sources.libs ?? [];
}

/** True when `specifier` is one a mapped source imports from published
 * JavaScript (not source-mapped): the resolver's realm rule, and the
 * `--strict` selection's input. */
export function provenancePublishedSpecifier(specifier: string): boolean {
  return state?.published.has(specifier) ?? false;
}

/** The specifiers a mapped source imports from the published package
 * `name`, in first-encounter order. */
export function provenancePublishedSpecifiers(name: string): string[] {
  const out: string[] = [];
  for (const spec of state?.published.keys() ?? []) {
    if (packageNameOfSpecifier(spec) === name) out.push(spec);
  }
  return out;
}

/** --strict lane: the shipped-JavaScript entry that answers `specifier` for
 * a package with no declarations of its own. No-op outside the lane. */
export function setPublishedImplementation(specifier: string, file: string): void {
  if (state === null || !state.strict) return;
  if (state.byDependency.has(specifier) || state.bySpecifier.has(specifier)) return;
  state.implementations.set(specifier, file);
}

/** The packages mapped sources import from their published JavaScript, in
 * first-encounter order, and whether any import of each is a value import.
 * `--strict` compiles each from its shipped JavaScript; an ordinary build
 * leaves them to package resolution. */
export function provenancePublishedPackages(): { name: string; value: boolean }[] {
  const out: { name: string; value: boolean }[] = [];
  for (const [spec, value] of state?.published ?? []) {
    const name = packageNameOfSpecifier(spec);
    const at = out.find((entry) => entry.name === name);
    if (at === undefined) out.push({ name, value });
    else if (value) at.value = true;
  }
  return out;
}

/** The app's entry file, the realm a mapped source's published imports
 * resolve in, or null outside --provenance-sources. */
export function provenanceRealmEntry(): string | null {
  return state?.sources.entry ?? null;
}

/** Installs the compile's `--strict` lane: the published-JS resolution
 * (shipped JavaScript compiled in place of an island or a refusal) applies
 * only there. Outside strict a build keeps its island path. */
export function setProvenanceStrict(strict: boolean): void {
  if (state !== null) state.strict = strict;
}

/** Whether this compile is the strict provenance lane. */
export function provenanceStrictLane(): boolean {
  return state?.strict === true;
}
