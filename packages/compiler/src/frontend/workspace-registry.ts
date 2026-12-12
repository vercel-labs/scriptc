/* A bare specifier can resolve through node_modules to a symlink whose real
 * location lies outside every node_modules directory — the workspace link
 * every monorepo tool installs for internal packages (pnpm, npm, yarn, and
 * bun workspaces all do). Node resolves and runs such a package exactly
 * like any installed one, and so does scriptc — but the resolved files'
 * REALPATHS carry no node_modules segment, so every path-keyed package
 * attribution (which package declared this symbol, which package does this
 * diagnostic belong to, is this file inside the --npm-static opt-in) needs
 * this registry: real package directory → package name, filled by the
 * resolver as workspace links are discovered and reset per load. */

const workspacePackageDirs = new Map<string, string>();
const workspaceSourceDirs = new Set<string>();

export function registerWorkspacePackage(name: string, realDir: string): void {
  workspacePackageDirs.set(realDir.split("\\").join("/"), name);
}

/** Records a workspace package whose bare import resolves to the package's
 * own TypeScript source (resolveWorkspaceSourceModule). Such a package
 * compiles from source, so its JavaScript modules are program modules like
 * its TypeScript ones. Keyed by the real package directory, so two links
 * that share a package name stay separate. */
export function registerWorkspaceSourcePackage(realDir: string): void {
  workspaceSourceDirs.add(realDir.split("\\").join("/"));
}

export function clearWorkspacePackages(): void {
  workspacePackageDirs.clear();
  workspaceSourceDirs.clear();
}

/** True when `name` is a registered workspace package — the NAME-keyed
 * twin of workspacePackageOfPath, for call sites that hold a bare import
 * specifier instead of a file path (a workspace member installed by COPY
 * has no out-of-node_modules files to match, but its name registered all
 * the same). */
export function isWorkspacePackageName(name: string): boolean {
  for (const n of workspacePackageDirs.values()) {
    if (n === name) return true;
  }
  return false;
}

/** The registered workspace package a path lies inside, or null. */
export function workspacePackageOfPath(path: string): string | null {
  const norm = path.split("\\").join("/");
  for (const [dir, name] of workspacePackageDirs) {
    if (norm === dir || (norm.startsWith(dir) && norm[dir.length] === "/")) return name;
  }
  return null;
}

/** The real directory of the innermost registered workspace package `path`
 * lies inside, or null. This is the package ROOT for provenance: a nested
 * package.json inside the package (a build-format marker such as
 * `dist/esm/package.json` holding `{"type": "module"}`) does not change
 * which package a file belongs to, or the path relative to it. */
export function workspacePackageDirOfPath(path: string): string | null {
  const norm = path.split("\\").join("/");
  let innermost: string | null = null;
  for (const dir of workspacePackageDirs.keys()) {
    if (
      (norm === dir || (norm.startsWith(dir) && norm[dir.length] === "/")) &&
      (innermost === null || dir.length > innermost.length)
    )
      innermost = dir;
  }
  return innermost;
}

/** True when the innermost registered workspace package containing `path`
 * compiles from its TypeScript source (registerWorkspaceSourcePackage). A
 * workspace package nested in a source package's directory answers for
 * itself. */
export function isWorkspaceSourcePath(path: string): boolean {
  if (workspaceSourceDirs.size === 0) return false;
  const norm = path.split("\\").join("/");
  let innermost: string | null = null;
  for (const dir of workspacePackageDirs.keys()) {
    if (
      (norm === dir || (norm.startsWith(dir) && norm[dir.length] === "/")) &&
      (innermost === null || dir.length > innermost.length)
    )
      innermost = dir;
  }
  return innermost !== null && workspaceSourceDirs.has(innermost);
}

/** Node's relative-specifier family: './x', '../x', and the bare '.' /
 * '..' directory forms (path resolution treats them identically —
 * real CLIs import `from '..'` for a parent directory's index).
 * Anything else is a package, builtin, or package.json-mediated
 * specifier. ('...' and friends are legal PACKAGE names — only the exact
 * dot forms are relative.) */
export function isRelativeSpecifier(spec: string): boolean {
  return spec === "." || spec === ".." || spec.startsWith("./") || spec.startsWith("../");
}

/** Package-name prefix of a bare specifier: "@scope/pkg/sub" becomes
 * "@scope/pkg", while "pkg/sub" becomes "pkg". */
export function packageNameOfSpecifier(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

/** Package name from a path under node_modules — the LAST node_modules
 * segment (nested installs blame the innermost package), scoped-aware:
 * ".../node_modules/@scope/pkg/dist/x.d.ts" → "@scope/pkg". Paths with no
 * node_modules segment answer their registered workspace package (the
 * realpath'd home of a symlinked workspace install), else null. */
export function npmPackageNameOf(file: string): string | null {
  // A path under node_modules comes from resolve()/realpath(), so it carries
  // the platform's separator: on Windows, splitting on "/" finds no segment.
  const parts = file.split("\\").join("/").split("/");
  const i = parts.lastIndexOf("node_modules");
  if (i < 0 || i + 1 >= parts.length) return workspacePackageOfPath(file);
  const first = parts[i + 1]!;
  if (first.startsWith("@")) {
    const second = parts[i + 2];
    return second ? `${first}/${second}` : first;
  }
  return first;
}
