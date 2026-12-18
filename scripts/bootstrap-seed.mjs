import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { completeSeedInputHashes } from "./seed-inputs.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const metadataName = "bootstrap-seed.json";
/** The seed identity format. Schema 4 records every compiler, runtime and
 * toolchain input instead of only the build scripts' import graph, so a seed
 * built from other sources cannot be accepted. */
const SCHEMA = 4;

/** A seed's identity: its instrumentation lane, the directory it was built in relative to the checkout, and every
 * file its executable is built from. The directory is relative rather than absolute so the seed can be restored by
 * another task that puts it in the same place; the FFI manifests and IR inside still name absolute paths, so the two
 * tasks must run at the same path. */
export function seedMetadata(directory, sanitize, inputs = completeSeedInputHashes(root)) {
  return {
    schema: SCHEMA,
    sanitize,
    directory: relative(root, resolve(directory)).split(sep).join("/"),
    inputs,
  };
}

/** The commit-independent identity of a seed at `directory` in one lane.
 * Two checkouts with the same build inputs agree; an edit to any compiler,
 * runtime or toolchain source changes it. */
export function seedInputDigest(directory, sanitize, inputs = completeSeedInputHashes(root)) {
  return createHash("sha256")
    .update(JSON.stringify(seedMetadata(directory, sanitize, inputs)))
    .digest("hex");
}

/** The key a cache stores a seed under. The runner image is part of it: the
 * seed's executable depends on the host toolchain and SDK the image
 * provides, and a restored seed must come from the same one. */
export function seedCacheKey(directory, sanitize, env = process.env) {
  const image = `${env["ImageOS"] ?? env["RUNNER_OS"] ?? "local"}-${env["ImageVersion"] ?? ""}`;
  return `bootstrap-seed-v1-${sanitize ? "san" : "plain"}-${image}-${seedInputDigest(directory, sanitize)}`;
}

/** Artifacts are scoped to one instrumentation lane, one relative directory,
 * and the recorded build inputs. A seed whose recorded inputs differ from
 * this checkout is rejected, loudly: a stale seed is a build bug, never a
 * silent cache hit. */
export function verifyBootstrapSeed(directory, sanitize) {
  const expected = seedMetadata(directory, sanitize);
  const metadata = JSON.parse(readFileSync(join(directory, metadataName), "utf8"));
  const recorded = metadata.inputs;
  const inputsMatch =
    recorded !== null &&
    typeof recorded === "object" &&
    Object.keys(recorded).length === Object.keys(expected.inputs).length &&
    Object.entries(expected.inputs).every(([path, hash]) => recorded[path] === hash);
  if (
    metadata.schema !== expected.schema ||
    metadata.sanitize !== expected.sanitize ||
    metadata.directory !== expected.directory ||
    !inputsMatch
  ) {
    throw new Error(
      `bootstrap seed identity does not match this lane, directory, or build inputs ` +
        `(recorded schema ${String(metadata.schema)} for ${String(metadata.directory)}; ` +
        `this checkout expects schema ${expected.schema} for ${expected.directory})`,
    );
  }
  for (const path of [
    "distribution/bin/scriptc",
    "distribution/bin/scriptc.json",
    ".scriptc/distribution-seed/cli.ir.json",
    ".scriptc/distribution-seed/cli.ll",
    ".scriptc/distribution-seed/compiler.ffi.json",
  ]) {
    if (!existsSync(join(directory, path))) throw new Error(`bootstrap seed is missing ${path}`);
  }
}

/** The environment a bootstrap seed builds with, over the inherited one. The
 * bootstrap compares the seed's LLVM with the native compiler's own emission,
 * which has no function layout. The layout only orders the functions, so the
 * seed is built without it. */
export function seedBuildEnvironment(sanitize) {
  return {
    SCRIPTC_SAN: sanitize ? "1" : "",
    SCRIPTC_NATIVE_EMIT_IR: "1",
    SCRIPTC_NATIVE_OPTIMIZATION: sanitize ? "dev" : "release",
    SCRIPTC_NATIVE_LAYOUT: "",
  };
}

function seedDirectory() {
  const directory = process.env.SCRIPTC_BOOTSTRAP_SEED_DIRECTORY;
  if (!directory) throw new Error("bootstrap seed directory is required");
  return directory;
}

async function main() {
  const directory = seedDirectory();
  const sanitize = process.env.SCRIPTC_SAN === "1";
  if (process.argv.includes("--cache-key")) {
    // The key is computed before any dependency is installed or anything is
    // built, so a cache hit skips the whole seed build.
    process.stdout.write(seedCacheKey(directory, sanitize) + "\n");
    return;
  }
  if (process.argv.includes("--verify")) {
    // A cache hit restores a seed built elsewhere; it is used only when every
    // input still matches this checkout.
    verifyBootstrapSeed(directory, sanitize);
    return;
  }
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("shared bootstrap seeds require the Linux x64 CI host");
  }
  mkdirSync(directory, { recursive: true });
  execFileSync(
    process.execPath,
    [
      "--max-old-space-size=12288",
      "--import",
      "tsx",
      join(root, "scripts/build-native-cli.mts"),
      join(directory, "distribution"),
    ],
    {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, ...seedBuildEnvironment(sanitize) },
    },
  );
  writeFileSync(
    join(directory, metadataName),
    JSON.stringify(seedMetadata(directory, sanitize)) + "\n",
  );
  verifyBootstrapSeed(directory, sanitize);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main();
