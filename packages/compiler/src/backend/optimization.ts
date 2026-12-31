/** Native optimization postures.
 *
 * - `release` (default): -O2 program code against the release runtime flavor.
 * - `dev`: -O0, source line tables, and cached object shards.
 * - `size`: -Oz program code in one partition with the release runtime.
 * - `speed`: -O3 plus optimizations that trade binary size and build time for
 *   run-time speed (a size-for-speed runtime flavor, inline reference
 *   counting). Release output never depends on them.
 *
 * Speed is an optimized posture everywhere release is: it shares release
 * linker flags and release-only program partitioning, and compiles at the
 * level above release (-O3 against the -O2 the release posture uses). Cache
 * keys spell it out so speed and release artifacts never share an identity;
 * release keys keep their historical shape (release is the absent default). */
export type NativeOptimization = "release" | "dev" | "speed" | "size";

export const NATIVE_OPTIMIZATIONS: readonly NativeOptimization[] = [
  "release",
  "dev",
  "speed",
  "size",
];

export function isNativeOptimization(value: unknown): value is NativeOptimization {
  return value === "release" || value === "dev" || value === "speed" || value === "size";
}

/** Whether a posture is optimized (`release`, covering release, speed, and size) or
 * unoptimized (`dev`). */
export function optimizationClass(optimization: NativeOptimization | undefined): "release" | "dev" {
  return optimization === "dev" ? "dev" : "release";
}

/** Compiler optimization flag for an unsanitized posture: `-O0` for dev, `-O2`
 * for release, `-O3` for speed, and `-Oz` for size. */
export function clangOptimizationFlag(
  optimization: NativeOptimization | undefined,
): "-O0" | "-O2" | "-O3" | "-Oz" {
  if (optimization === "dev") return "-O0";
  if (optimization === "size") return "-Oz";
  return optimization === "speed" ? "-O3" : "-O2";
}

/** Cache-key parts for a posture; empty for release so historical release
 * keys are unchanged. */
export function optimizationKeyParts(optimization: NativeOptimization | undefined): string[] {
  return optimization === undefined || optimization === "release"
    ? []
    : [`optimization-${optimization}`];
}

/** Posture as an optional options field: release stays absent. */
export function optimizationField(optimization: NativeOptimization | undefined): {
  optimization?: "dev" | "speed" | "size";
} {
  return optimization === undefined || optimization === "release" ? {} : { optimization };
}
