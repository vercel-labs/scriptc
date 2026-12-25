#!/usr/bin/env node
import { createHash } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";

const root = process.env.SCRIPTC_RUNTIME_PACK_ROOT;
if (!root) throw new Error("runtime-pack verification requires package wrapper configuration");
const manifest = JSON.parse(await readFile(join(root, "runtime-pack.json"), "utf8"));
const packageManifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
if (
  manifest.schema !== "scriptc.runtime-pack.v1" ||
  manifest.format !== 1 ||
  manifest.package !== packageManifest.name ||
  manifest.version !== packageManifest.version
)
  throw new Error("runtime pack identity does not match package.json");
const artifacts = [
  ...Object.values(manifest.flavors).flatMap((flavor) =>
    flavor.runtime_units.flatMap((unit) => unit.variants),
  ),
  ...manifest.archives,
  ...(manifest.data ?? []),
  ...(manifest.headers ?? []),
  ...(manifest.sysroot?.files ?? []),
];
for (const artifact of artifacts) {
  const bytes = await readFile(join(root, artifact.path));
  if (
    bytes.length !== artifact.size ||
    createHash("sha256").update(bytes).digest("hex") !== artifact.sha256
  )
    throw new Error(`runtime pack hash mismatch: ${artifact.path}`);
}
// The wasm32-wasi pack also vendors the WASI Preview 1 adapters that the
// wasm32-wasip2 component wrap composes with. They are committed artifacts,
// not built ones, and the compiler verifies them again before every use.
const adaptersPath = join(root, "wasi-adapters", "adapters.json");
const adaptersText = await readFile(adaptersPath, "utf8").catch(() => null);
if (adaptersText !== null) {
  const adapters = JSON.parse(adaptersText);
  for (const [kind, adapter] of Object.entries(adapters.adapters ?? {})) {
    const bytes = await readFile(join(root, adapter.path));
    if (
      bytes.length !== adapter.size ||
      createHash("sha256").update(bytes).digest("hex") !== adapter.sha256
    )
      throw new Error(`WASI component adapter hash mismatch: ${kind} (${adapter.path})`);
  }
}
for (const license of manifest.licenses) await access(join(root, license.path));
process.stdout.write(
  `verified ${manifest.package}@${manifest.version}: ${artifacts.length} artifacts\n`,
);
// How the committed runtime profile matched the pack that was built or
// restored (profile-match.mjs), so a log shows which profile a pack holds.
const profile = manifest.flavors.speed?.runtime_profile;
if (profile?.annotated_names !== undefined)
  process.stdout.write(
    `runtime profile: ${profile.mismatched_names} of the ${profile.annotated_names + profile.mismatched_names} functions it describes changed since it was collected (${profile.mismatched} of ${profile.annotated + profile.mismatched} per unit object), holding ${((100 * profile.mismatched_counts) / (profile.annotated_counts + profile.mismatched_counts)).toFixed(2)}% of its counts\n`,
  );
