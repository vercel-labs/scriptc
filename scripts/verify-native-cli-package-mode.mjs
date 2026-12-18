#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const [tarball, expectedName] = process.argv.slice(2);
if (!tarball || !expectedName) {
  throw new Error("usage: verify-native-cli-package-mode.mjs <tarball> <package-name>");
}

const work = mkdtempSync("/tmp/scriptc-native-cli-package-mode-");
try {
  execFileSync("tar", ["-xzf", tarball, "-C", work]);
  const root = join(work, "package");
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (manifest.name !== expectedName) {
    throw new Error(`expected ${expectedName} in ${tarball}, found ${manifest.name}`);
  }
  const windows = manifest.name.replace("@scriptc/cli-", "").startsWith("win32-");
  const extension = windows ? ".exe" : "";
  const binary = join(root, "dist", "bin", `scriptc${extension}`);
  if (!existsSync(binary)) {
    throw new Error(`${expectedName} does not ship dist/bin/scriptc${extension}`);
  }
  const toolchain = JSON.parse(readFileSync(binary + ".json", "utf8"));
  // A Windows build writes the manifest's relative paths with backslashes.
  const hostPath = (value) => value.replaceAll("\\", "/");

  // A package manager marks a packed file executable when package.json lists
  // it in bin: npm and pnpm pack a bin entry as 0755, and every other payload
  // as 0644. These are the executables the installed compiler spawns, so each
  // must be a bin entry: a missing declaration silently costs the mode again.
  const bin = manifest.bin ?? {};
  const listed = new Map(
    Object.entries(bin).map(([name, path]) => [hostPath(path).replace(/^\.\//, ""), name]),
  );
  const distributionRelative = (path) => {
    const inside = relative(join(root, "dist"), resolve(path));
    if (inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside)) {
      throw new Error(`toolchain asset outside the distribution: ${path}`);
    }
    return join("dist", inside);
  };
  const executables = [
    join("dist", "bin", `scriptc${extension}`),
    distributionRelative(resolve(dirname(binary), hostPath(toolchain.ts7))),
    ...(toolchain.tsc_ts === undefined
      ? []
      : [distributionRelative(resolve(dirname(binary), hostPath(toolchain.tsc_ts)))]),
  ];
  const modeOf = (path) => statSync(join(root, path)).mode & 0o777;
  for (const path of executables) {
    if (!existsSync(join(root, path))) throw new Error(`${expectedName} is missing ${path}`);
    const name = listed.get(path);
    if (name === undefined) {
      throw new Error(
        `${expectedName} must declare ${path} as an npm bin so packs keep its executable mode ` +
          `(package.json "bin" has ${Object.keys(bin).length === 0 ? "no entries" : Object.keys(bin).join(", ")})`,
      );
    }
    if (windows) continue;
    const mode = modeOf(path);
    if (mode !== 0o755) {
      throw new Error(
        `${expectedName} ${path} (${name}) has mode ${mode.toString(8)} in ${tarball}, expected 755`,
      );
    }
  }
  // A bin entry is linked into the installing project's .bin, so it must run
  // too. Keep the check to files this package carries: the toolchain's other
  // paths are dependency packages verified by their own package checks.
  if (!windows) {
    for (const [name, path] of Object.entries(bin)) {
      const full = join(root, hostPath(path));
      if (!existsSync(full)) continue;
      const mode = statSync(realpathSync(full)).mode & 0o777;
      if (mode !== 0o755) {
        throw new Error(
          `${expectedName} bin ${name} (${path}) has mode ${mode.toString(8)} in ${tarball}, expected 755`,
        );
      }
    }
  }
  process.stdout.write(
    windows
      ? `verified ${expectedName} compiler, checker and tsc-ts npm bin entries\n`
      : `verified ${expectedName} compiler, checker and tsc-ts tarball mode 755 and npm bin entries\n`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
