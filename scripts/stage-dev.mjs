#!/usr/bin/env node
/* Stages the `scriptc dev` files into a platform package before it is packed.
 *
 * The development command is not part of the small `scriptc` package: users
 * who never run it should not install its code. It rides in the platform
 * compiler package they already install, where it costs a few tens of
 * kilobytes beside the native compiler, and the launcher finds it there.
 *
 *   node scripts/stage-dev.mjs <platform-package-dir>
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Copies the development files, the refusal table and the bundled @scriptc
 * shims into `<platform>/dist/dev`, and returns that directory. */
export function stageDev(platformDirectory, { source, packages } = {}) {
  const sourceDirectory = source ?? join(repoRoot, "packages", "cli", "dev");
  const packagesDirectory = packages ?? join(repoRoot, "packages");
  const destination = join(platformDirectory, "dist", "dev");
  rmSync(destination, { recursive: true, force: true });
  mkdirSync(destination, { recursive: true });
  cpSync(sourceDirectory, destination, { recursive: true });

  const refusals = join(packagesDirectory, "experimental", "refusals.json");
  if (existsSync(refusals)) {
    const target = join(destination, "refusals.json");
    const text = readFileSync(refusals);
    let current = null;
    try {
      current = readFileSync(target);
    } catch {
      // Not copied yet.
    }
    if (current === null || !current.equals(text)) writeFileSync(target, text);
  }

  const copy = (from, to) => {
    const file = join(packagesDirectory, from);
    if (!existsSync(file)) return;
    const target = join(destination, "shims", to);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(file, target);
  };
  copy("experimental/index.js", "experimental/index.js");
  copy("experimental/dual-run.js", "experimental/dual-run.js");
  copy("experimental/dual-run-core.js", "experimental/dual-run-core.js");
  copy("experimental/dual-run/reporter.js", "experimental/dual-run/reporter.js");
  copy("experimental/register.js", "experimental/register.js");
  copy("node/index.js", "node/index.js");
  copy("threads/index.js", "threads/index.js");
  return destination;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const platform = process.argv[2];
  if (platform === undefined) {
    console.error("usage: node scripts/stage-dev.mjs <platform-package-dir>");
    process.exitCode = 1;
  } else {
    stageDev(resolve(platform));
  }
}
