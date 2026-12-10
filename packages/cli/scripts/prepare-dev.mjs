import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Prepares the packed `dev/` directory.
 *
 * `scriptc dev` needs the load-time refusal table and the pure-JavaScript
 * implementations of @scriptc/experimental, @scriptc/node and @scriptc/threads
 * even when a project installs only `scriptc`. The workspace keeps one copy
 * of each; this script copies them into the package before it is packed.
 * Nothing runs at install time. */
export function prepareDev(directory) {
  const dev = join(directory, "dev");
  const packages = resolve(directory, "..");
  mkdirSync(dev, { recursive: true });

  const refusals = join(packages, "experimental", "refusals.json");
  if (existsSync(refusals)) {
    const target = join(dev, "refusals.json");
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
    const source = join(packages, from);
    if (!existsSync(source)) return;
    const destination = join(dev, "shims", to);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(source, destination);
  };
  copy("experimental/index.js", "experimental/index.js");
  copy("experimental/dual-run.js", "experimental/dual-run.js");
  copy("experimental/dual-run-core.js", "experimental/dual-run-core.js");
  copy("experimental/dual-run/reporter.js", "experimental/dual-run/reporter.js");
  copy("experimental/register.js", "experimental/register.js");
  copy("node/index.js", "node/index.js");
  copy("threads/index.js", "threads/index.js");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareDev(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
}
