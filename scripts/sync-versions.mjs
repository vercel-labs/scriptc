#!/usr/bin/env node
// Stamps the version from packages/cli/package.json into packages/runtime
// packages/compiler, runtime, and platform helper packages so every component
// participating in the helper protocol moves in lockstep.
// Usage: node scripts/sync-versions.mjs
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifest = (pkg) => `${root}packages/${pkg}/package.json`;
const read = (path) => JSON.parse(readFileSync(path, "utf8"));

const version = read(manifest("cli")).version;
if (typeof version !== "string" || version.length === 0) {
  console.error("packages/cli/package.json has no version");
  process.exit(1);
}

// Every package the release workflow holds to the CLI version, discovered
// from the tree instead of listed: a package added since the last release is
// stamped by the next bump whether or not someone remembered to name it here.
// A private package still moves with the protocol when it is a platform pack
// (it declares os and cpu), as the libnode packs do; private internal
// packages (libnode-common, runtime-pack-common) keep their own versions.
const RELEASE_PACKAGE =
  /^(runtime|compiler|experimental|node|threads|types|cli)(-|$)|^(llvm|libnode)-/;
const isPlatformPack = (json) => Array.isArray(json.os) && Array.isArray(json.cpu);
const packages = readdirSync(join(root, "packages"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .filter((pkg) => {
    if (!RELEASE_PACKAGE.test(pkg)) return false;
    const json = read(manifest(pkg));
    return json.private !== true || isPlatformPack(json);
  })
  .sort();
for (const pkg of packages) {
  const path = manifest(pkg);
  const json = read(path);
  if (json.version === version) {
    console.log(`packages/${pkg}: already ${version}`);
    continue;
  }
  console.log(`packages/${pkg}: ${json.version} -> ${version}`);
  json.version = version;
  writeFileSync(path, JSON.stringify(json, null, 2) + "\n");
}
