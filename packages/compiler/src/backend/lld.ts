import { realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The executable `command` names: a path, or the first match on PATH. */
export function resolveCommandFile(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (command.includes("/")) return isFile(command) ? resolve(command) : null;
  for (const directory of (env["PATH"] ?? "/usr/bin:/bin").split(delimiter)) {
    const candidate = join(directory || ".", command);
    if (isFile(candidate)) return isAbsolute(candidate) ? candidate : resolve(candidate);
  }
  return null;
}

/**
 * The ld.lld that `-fuse-ld=lld` selects for the compiler driver `driver`:
 * in the directory of the driver's executable (where clang looks first) or
 * on PATH. Linking still falls back to the driver's default linker when a
 * link with lld fails.
 */
export function resolvedLldFile(
  driver: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const file = resolveCommandFile(driver, env);
  if (file === null) return null;
  try {
    for (const directory of new Set([dirname(file), dirname(realpathSync(file))])) {
      const candidate = join(directory, "ld.lld");
      if (isFile(candidate)) return candidate;
    }
  } catch {
    return null;
  }
  return resolveCommandFile("ld.lld", env);
}

/** Whether the compiler driver `driver` finds ld.lld for `-fuse-ld=lld`. */
export function driverFindsLld(driver: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return resolvedLldFile(driver, env) !== null;
}

/** `-fuse-ld=lld` for Linux links. A distribution ships its own `ld.lld`
 * beside the LLVM helper; `bundled` names it, and the driver runs that file
 * instead of searching beside itself and on PATH. */
export function lldLinkerArgs(
  platform: string,
  driver: string,
  env: NodeJS.ProcessEnv = process.env,
  bundled?: string,
): string[] {
  if (platform !== "linux" || env["SCRIPTC_LINKER"] !== undefined) return [];
  const lld = bundled ?? env["SCRIPTC_LLD"];
  if (lld !== undefined && isFile(lld)) return [`-fuse-ld=${lld}`];
  return driverFindsLld(driver, env) ? ["-fuse-ld=lld"] : [];
}

/** The one-line warning a Linux link prints when it could not use lld. */
export function lldFallbackWarning(reason: string): string {
  return (
    `scriptc: warning: ${reason}; linking with the driver's default linker ` +
    "makes the executable much larger (install lld or set SCRIPTC_LINKER)\n"
  );
}

/** Why a link that carries the profile's function layout cannot fall back to
 * the driver's default linker, or null when it carries no layout. The layout
 * reaches lld through `--symbol-ordering-file`; a driver's own linker lays the
 * functions out in its own order, so the executable would no longer match the
 * profile it was built from and the profile check would blame the wrong thing
 * long after the real failure. A link without a layout keeps the fallback. */
export function lldLayoutFailure(reason: string, layout: boolean): string | null {
  if (!layout) return null;
  return (
    `the link could not apply the profile's function layout (${reason}); ` +
    "a build laid out without it would not match the profile the compiler was optimized with, " +
    "so the link stops here instead of falling back to the driver's default linker — " +
    "install lld, set SCRIPTC_LINKER, or unset SCRIPTC_NATIVE_PROFILE_USE to link without a layout"
  );
}

/** The line of a link failure that names lld, or the first line, for a
 * one-line warning. */
export function lldFailureLine(detail: string): string {
  const lines = detail
    .split("\n")
    .map((text) => text.trim())
    .filter((text) => text !== "");
  const line =
    lines.find((text) => text.includes("ld.lld") || text.includes("lld:")) ?? lines[0] ?? "";
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

/**
 * The link inputs for a Linux link without lld. The runtime's
 * scr_glibc_math.c defines glibc's floor, fmod, frexp and a few others as
 * hidden functions so that a program calling no other libm function starts
 * without libm.so. That works with lld, which garbage-collects the unused
 * definitions and decides `--as-needed` from the live code. GNU ld decides
 * `--as-needed` before section GC, so the runtime's unreachable code keeps
 * libm needed, and it keeps every regular definition of a name that a needed
 * shared library also defines, hidden or not: the unit would add all of its
 * code to every executable and save nothing. Its functions answer what
 * glibc's do, so linking glibc's own instead is equivalent. A musl
 * executable is static and has no libm.so to keep needed, so its links keep
 * the unit, which replaces the libc's slower definitions there.
 */
export function inputsWithoutLld(
  target: { readonly platform: string; readonly name: string },
  inputs: readonly string[],
): string[] {
  return target.platform === "linux" && !target.name.endsWith("-musl")
    ? inputs.filter((input) => basename(input) !== "scr_glibc_math.o")
    : [...inputs];
}
