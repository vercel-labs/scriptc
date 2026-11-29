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

  notes: string[];
}

interface RegistryState {
  bySpecifier: Map<string, string>;
  byDependency: Map<string, string>;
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
        : { bySpecifier: new Map(), byDependency: new Map(), packageDirs: [], sources };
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
  state = { bySpecifier, byDependency, packageDirs, sources };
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
  return paths;
}

/** The "lib" entries the mapped packages' own tsconfigs name. */
export function provenanceLibs(): readonly string[] {
  return state?.sources.libs ?? [];
}
