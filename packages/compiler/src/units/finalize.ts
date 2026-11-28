/* SCRIPTC_UNITS=observe's last step: hand the observation to the unit store
 * and evict old cache entries. Report-only — a failure here never fails the
 * build — but the eviction half has a security boundary: it may run only on
 * the root `prepareBuildCacheRoot` admitted, never on the raw configured
 * path. */

import { join } from "node:path";
import { buildCacheRoot, prepareBuildCacheRoot, pruneBuildCache } from "../backend/build-cache.js";
import { nativeCodegenTarget } from "../backend/targets.js";
import type { CompileRequestOptions } from "../compile-types.js";
import { coverageCompilerIdentity } from "../coverage/verdict-startup.js";
import { loweringOptions } from "../executable/lowered.js";
import type { PreparedExecutableModule } from "../executable/prepare.js";
import { frontendEnvironment } from "../frontend/environment.js";
import type { FfiProfile } from "../ffi/ffi-manifest.js";
import { ffiProfileDigest } from "./key.js";
import { observeUnits } from "./observe.js";

/** SCRIPTC_UNITS=observe: report and store the unit graph, keys and
 * summaries of a build that already lowered. */
export async function finishObservedUnits(
  observation: NonNullable<PreparedExecutableModule["unitObservation"]>,
  opts: CompileRequestOptions,
  ffi: FfiProfile | null,
  buildPlatform: string,
): Promise<void> {
  const root = await prepareBuildCacheRoot(buildCacheRoot());
  const storeRoot = root === null ? null : join(root, "units-v2");
  let compilerIdentity: string | null = null;
  if (storeRoot !== null) {
    const implementation = await coverageCompilerIdentity(storeRoot);
    compilerIdentity = implementation?.digest ?? null;
  }
  const protectedPaths = new Set<string>();
  try {
    observeUnits(
      observation,
      {
        compilerIdentity,
        target: nativeCodegenTarget()?.llvmTriple ?? buildPlatform,
        optimization: opts.optimization ?? "release",
        lowering: loweringOptions(opts),
        ffiDigest: ffi === null ? null : ffiProfileDigest(ffi),
        environment: frontendEnvironment().map(([name, value]) => [name, value ?? ""] as const),
        storeRoot,
      },
      protectedPaths,
    );
  } catch {
    /* the observation is a report, not a build step */
  }
  // The admitted root only. A null root means there is no cache or the
  // configured override failed the privacy admission check (a shared,
  // group/world-writable directory); walking that raw path would let the
  // sweep unlink files in a directory other local users can write, and a
  // subdirectory swapped for a symlink between the walk and the unlink
  // could move the deletion outside the cache.
  if (root !== null) await pruneBuildCache(root, protectedPaths);
}
