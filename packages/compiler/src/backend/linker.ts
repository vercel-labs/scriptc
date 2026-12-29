/** Platform-linker invocation for a previously created native link plan.
 *
 * No source file is accepted here.  That makes it mechanically impossible
 * for the helper/runtime-pack executable route to compile generated or
 * runtime C as part of linking.
 */
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { copyFile, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { delimiter } from "node:path";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { CcCompileError, subprocessFailureDetail } from "./native/process.js";
import { NativeCodegenError } from "./native-codegen-core.js";
import {
  staticExecutableRefusal,
  staticLinkFailureNote,
  staticLinkMapArgs,
  type NativeTargetPlatform,
  type NativeTargetSpec,
} from "./targets.js";
import { nativeArtifactDependenciesStillMatch } from "./native/artifact-stamps.js";
import { parseLinkTraceFiles } from "./native/linker-fingerprint.js";
import { namedLinkInputDependencies } from "./link-inputs.js";
import {
  toolchainEnvironmentCachePolicy,
  toolchainEnvironmentFingerprint,
} from "./toolchain-environment.js";
import { type NativeArtifactDependency, type ValidatedNativeArtifact } from "./native/contracts.js";
import {
  RuntimePackError,
  stageRuntimePackArtifacts,
  type RuntimePackSelection,
} from "./runtime-pack.js";
import type { NativeLinkPlan } from "./link-plan.js";
import {
  inputsWithoutLld,
  lldFailureLine,
  lldFallbackWarning,
  lldLinkerArgs,
  resolveCommandFile,
  resolvedLldFile,
} from "./lld.js";
import {
  bundledLinkPlan,
  bundledLinkRefusal,
  bundledLinkerMode,
  useBundledLinker,
  type BundledLinkPlan,
} from "./bundled-link.js";
import {
  resolveNativeHelperExecutable,
  resolveNativeHelperSupportsLinks,
} from "./native-codegen.js";
import { hugeTextLinkerArgs, rewriteHugeTextExecutable } from "./huge-text.js";
import { systemLibraryLinkerArgs } from "./link-plan-core.js";
import { wrapWasiComponent } from "./wasi-component.js";
import {
  createDarwinDebugSymbols,
  installDarwinDebugSymbols,
  readDarwinDebugSymbols,
} from "./debug-symbols.js";

const execFileAsync = promisify(execFile);

/** The linker (or linker driver) is independent from SCRIPTC_CC.  A plain
 * `clang` is the initial macOS driver because it locates the selected SDK and
 * CRT inputs; it receives only objects and archives on this route. A host
 * without that driver links with its own C compiler instead (see
 * selectPlatformLinker). */
export function resolvePlatformLinker(
  env: NodeJS.ProcessEnv = process.env,
  defaultLinker: string = "clang",
): string {
  return env["SCRIPTC_LINKER"] || defaultLinker;
}

/** The host target's own triple, the ABI a host C compiler links. A host
 * without clang links its own Linux target with gcc or cc, and no other
 * target: a GCC driver has no `-target` and cannot cross-compile. */
export function hostNativeLinkerTriple(
  platform: string = process.platform,
  arch: string = process.arch,
): string | null {
  if (platform !== "linux") return null;
  if (arch === "x64") return "x86_64-unknown-linux-gnu";
  if (arch === "arm64") return "aarch64-unknown-linux-gnu";
  return null;
}

/** Whether `linker` is a host C compiler's driver (GCC, or a `cc` that stands
 * for it). Its own `--version` answer decides the family, because the name a
 * driver is spelled with is not evidence of what it runs: `$CC` may name a
 * wrapper that runs GCC, and a wrapper called `toolchain` is not spelled
 * `gcc`. Only these drivers are offered as the fallback below, and only they
 * need a link line without `-target`. A driver of another family is not
 * assumed to reject the pair. */
function isHostCCompilerDriver(env: NodeJS.ProcessEnv, linker: string): boolean {
  const probed = probeHostCDriverFamily(env, linker);
  if (probed === "gcc") return true;
  if (probed === "clang") return false;
  // A driver that names no family in its `--version` line, or does not answer
  // at all, keeps the rule its spelling gives.
  const name = basename(linker.replace(/\\/g, "/")).replace(/\.exe$/i, "");
  return /^(?:(?:[a-z0-9_]+-)*gcc(?:-[0-9][0-9.]*)?|cc|c\+\+|g\+\+)$/.test(name);
}

/** The C compiler family a driver reports for itself. */
type HostCDriverFamily = "gcc" | "clang" | "unknown";

/** Families already read from a driver program image, keyed by the identity
 * that tells one generation of that file from its replacement and by the
 * environment the probe answered under. One build links several executables
 * with one driver, and a probe starts the driver every time. Only a program
 * image is cached: its `--version` answer is the answer of its own bytes. */
const hostCDriverFamilies = new Map<string, HostCDriverFamily>();

const HOST_C_DRIVER_FAMILY_CACHE_LIMIT = 128;

/** The environment a probe runs under: the caller's, with the C locale pinned
 * so a translated banner cannot change the answer. It is also what the cache
 * records, so a driver that dispatches from its environment is read again
 * when that environment changes. */
function hostCDriverProbeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...env, LC_ALL: "C" };
}

/** What a family is cached under: the generation of the file the spelling
 * resolves to, and the environment the probe ran under. A driver is not
 * always the file it runs: a `ccache`-style shim is a program image of its
 * own that answers as the compiler its `PATH` or `CC` selects, so the
 * environment is part of what its answer says. */
function hostCDriverFamilyKey(identity: string, probeEnv: NodeJS.ProcessEnv): string {
  const digest = createHash("sha256").update(identity);
  for (const name of Object.keys(probeEnv).sort()) {
    const value = probeEnv[name];
    if (value === undefined) continue;
    digest.update("\0").update(name).update("=").update(value);
  }
  return digest.digest("hex");
}

/** The family a driver's own `--version` output names. GCC and Clang both
 * answer `--version` with their project name; `-dumpmachine` cannot separate
 * them, because Clang prints a target triple for it as well. */
function classifyDriverVersion(text: string): HostCDriverFamily {
  const lower = text.toLowerCase();
  if (/\bclang\b|\bllvm\b/.test(lower)) return "clang";
  if (/\bgcc\b|\bg\+\+\b|gnu compiler collection|free software foundation/.test(lower))
    return "gcc";
  return "unknown";
}

/** Reads the family from the program file itself. The probe environment is
 * pinned to the C locale so a translated banner cannot change the answer. Both
 * streams are read whether the driver exits zero or not: some GCC builds and
 * wrappers print their `--version` banner to stderr, so the exit status does
 * not say which stream carries it, and a wrapper's own exit status does not
 * hide a banner either. */
function readHostCDriverFamily(path: string, probeEnv: NodeJS.ProcessEnv): HostCDriverFamily {
  const probe = spawnSync(path, ["--version"], {
    env: probeEnv,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5_000,
    windowsHide: true,
  });
  const output = [probe.stdout, probe.stderr]
    .filter((part): part is string => typeof part === "string")
    .join("\n");
  return classifyDriverVersion(output);
}

/** The family the driver `linker` resolves to reports, or null when the
 * spelling resolves to no file this process may run. */
function probeHostCDriverFamily(env: NodeJS.ProcessEnv, linker: string): HostCDriverFamily | null {
  const program = resolvePlatformLinkerProgram(env, linker);
  if (program === null) return null;
  const probeEnv = hostCDriverProbeEnv(env);
  // A script wrapper answers with the driver it runs, and it chooses that
  // driver at run time: from its arguments, from its environment, or from a
  // compiler that replaces another on the path it searches. The wrapper file
  // is the same for every one of those, so no key the file gives separates
  // them, and a family kept from an earlier link would hand this link the
  // driver it no longer runs. Its answer is read again instead of kept.
  if (!programIsSelfContained(program.path)) return readHostCDriverFamily(program.path, probeEnv);
  const key = hostCDriverFamilyKey(program.identity, probeEnv);
  const known = hostCDriverFamilies.get(key);
  if (known !== undefined) return known;
  const family = readHostCDriverFamily(program.path, probeEnv);
  if (hostCDriverFamilies.size >= HOST_C_DRIVER_FAMILY_CACHE_LIMIT) hostCDriverFamilies.clear();
  hostCDriverFamilies.set(key, family);
  return family;
}

/** Driver spellings a native link may try, in order: the target's own driver,
 * then the host C compiler named by CC, cc, and gcc. A slim Linux image ships
 * build-essential without clang, and the GCC driver takes the same object,
 * archive and `-Wl,` inputs the target's driver does. */
export function platformLinkerCandidates(
  env: NodeJS.ProcessEnv = process.env,
  defaultLinker: string = "clang",
): string[] {
  const candidates = [defaultLinker];
  if (defaultLinker === "clang") {
    // A CC value that carries arguments ("ccache gcc") is not one driver
    // spelling, and a link invocation cannot apply them, so it is skipped
    // rather than run as a program of its own.
    const cc = env["CC"]?.trim();
    if (cc !== undefined && cc !== "" && !/\s/.test(cc)) candidates.push(cc);
    candidates.push("cc", "gcc");
  }
  return [...new Set(candidates)];
}

/** A resolved driver and whether it is the host's C compiler standing in for
 * the target's own driver. */
export interface PlatformLinkerSelection {
  /** The driver spelling to spawn. */
  readonly linker: string;
  /** The host C compiler links this host's own target: its link line carries
   * no `-target` pair. False for a driver that takes the target triple. */
  readonly nativeHostDriver: boolean;
}

/** The driver a native link runs. A resolved driver is preferred in the order
 * platformLinkerCandidates gives; a candidate whose file is present but not
 * executable does not resolve. When none resolves, the target's own driver
 * spelling is returned so the spawn names the driver to install. */
export function selectPlatformLinker(
  env: NodeJS.ProcessEnv = process.env,
  target: {
    readonly platform: string;
    readonly defaultLinker: string;
    readonly linkerTargetTriple: string;
  },
  hostTriple: string | null = hostNativeLinkerTriple(),
): PlatformLinkerSelection {
  const explicit = env["SCRIPTC_LINKER"];
  if (explicit !== undefined && explicit !== "")
    return { linker: explicit, nativeHostDriver: false };
  for (const candidate of platformLinkerCandidates(env, target.defaultLinker)) {
    if (resolvePlatformLinkerProgram(env, candidate) === null) continue;
    const nativeHostDriver = isHostCCompilerDriver(env, candidate);
    // A host C compiler links the host's own target only. With any other
    // target the link keeps the missing-driver error, which names the driver
    // the target actually needs. This covers `$CC`: a wrapper around GCC is
    // that same driver whatever it is called.
    if (nativeHostDriver && hostTriple !== target.linkerTargetTriple) continue;
    return { linker: candidate, nativeHostDriver };
  }
  return { linker: target.defaultLinker, nativeHostDriver: false };
}

/** A link line without the clang-only `-target <triple>` pairs. A host C
 * compiler links its own target and has no such option, so the pair is
 * dropped rather than passed on. */
export function driverArgsWithoutTarget(args: readonly string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) return kept;
    if (arg === "-target" || arg === "--target") {
      // The triple that follows is the option's value.
      index += 1;
      continue;
    }
    if (arg.startsWith("-target=") || arg.startsWith("--target=")) continue;
    kept.push(arg);
  }
  return kept;
}

/** A linker spelling resolved the way process spawning resolves it, with the
 * file identity that distinguishes this executable from any replacement. */
interface PlatformLinkerProgram {
  /** Canonical path of the file a spawn of the spelling starts. */
  readonly path: string;
  /** Path and stat fields, joined; equal only for the same file generation. */
  readonly identity: string;
}

/** Exact executable selected for a linker spelling.  The object-only route
 * must still invalidate an early executable when a new `clang` appears ahead
 * of an unchanged PATH entry; relying on the string "clang" would restore a
 * binary it did not link. */
function resolvePlatformLinkerProgram(
  env: NodeJS.ProcessEnv,
  linker: string = resolvePlatformLinker(env),
): PlatformLinkerProgram | null {
  const hasSeparator = linker.includes("/") || linker.includes("\\");
  const pathEntries = hasSeparator ? [""] : (env["PATH"] ?? "/usr/bin:/bin").split(delimiter);
  const extensions =
    process.platform === "win32" && !/\.[^/\\]+$/.test(linker)
      ? (env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";")
      : [""];
  for (const entry of pathEntries) {
    const base = hasSeparator
      ? isAbsolute(linker)
        ? linker
        : resolve(linker)
      : join(entry === "" ? process.cwd() : entry, linker);
    for (const extension of extensions) {
      const candidate = `${base}${extension}`;
      try {
        if (!existsSync(candidate)) continue;
        const canonical = realpathSync(candidate);
        const info = statSync(canonical);
        if (!info.isFile()) continue;
        // A file a spawn cannot start is not a driver: a `clang` left behind
        // without its execute bit must not mask the `cc` behind it.
        if (!isRunnableFile(canonical)) continue;
        return {
          path: canonical,
          identity: [canonical, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(
            "\0",
          ),
        };
      } catch {
        // Keep searching PATH exactly as process spawning does.
      }
    }
  }
  return null;
}

/** Whether `path` may be started as a program. Windows has no execute
 * permission bit, and Node's access check there only asks for existence. */
function isRunnableFile(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function platformLinkerIdentity(
  env: NodeJS.ProcessEnv,
  linker: string = resolvePlatformLinker(env),
): string {
  return resolvePlatformLinkerProgram(env, linker)?.identity ?? `<unresolved:${linker}>`;
}

/** Whether `path` starts with a program image rather than a script
 * interpreter line. A script's own bytes do not describe what it runs: the
 * interpreter, and whatever the script decides from its surroundings at run
 * time, stay outside the identity of the file. */
function programIsSelfContained(path: string): boolean {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(path, "r");
    const magic = Buffer.alloc(2);
    const read = readSync(descriptor, magic, 0, magic.length, 0);
    return !(read === magic.length && magic.toString("latin1") === "#!");
  } catch {
    return false;
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}

/** The linker program a driver runs when the link line names no `-fuse-ld`.
 * The driver reports it by name, and that name is resolved on PATH the way
 * the driver resolves it, so a new higher-priority `ld` appears in the
 * identity even though PATH and the driver file are unchanged. */
async function defaultLinkerIdentity(linker: string, env: NodeJS.ProcessEnv): Promise<string> {
  try {
    const reported = await execFileAsync(linker, ["-print-prog-name=ld"], {
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    const program = reported.stdout.trim();
    if (program === "") return "<no-default-linker>";
    return platformLinkerIdentity(env, program);
  } catch {
    return env["SCRIPTC_LINKER"] === undefined
      ? `<unavailable:${linker}:${randomUUID()}>`
      : `<unavailable:${linker}>`;
  }
}

/** Cache-route identity for an object-only platform-link invocation.  The
 * complete executable cache additionally records and revalidates the
 * linker's resolved SDK/CRT inputs before it restores an executable.  This
 * deliberately performs no synthetic C compilation: the linker receives
 * only the helper-produced program object and runtime-pack artifacts. */
export async function executableLinkerEnvironmentFingerprint(
  env: NodeJS.ProcessEnv = process.env,
  target: Pick<NativeTargetSpec, "platform" | "defaultLinker" | "linkerTargetTriple"> | null = null,
): Promise<string> {
  // The driver the link runs, with the host C compiler fallback: a host
  // without clang links with gcc, and the fingerprint must follow that
  // driver's own file rather than a clang that is not there.
  const selection = selectPlatformLinker(
    env,
    target ?? {
      platform: process.platform,
      defaultLinker: "clang",
      linkerTargetTriple: hostNativeLinkerTriple() ?? "",
    },
  );
  const linker = selection.linker;
  const linkerIdentity = platformLinkerIdentity(env, linker);
  let effectiveDriverIdentity: string;
  if (selection.nativeHostDriver) {
    // A host C compiler has no `-print-prog-name=clang`: it is the driver,
    // and the link depends on nothing beyond the file it runs from.
    effectiveDriverIdentity = linkerIdentity;
  } else {
    try {
      const selected = await execFileAsync(linker, ["-print-prog-name=clang"], {
        env,
        maxBuffer: 16 * 1024 * 1024,
      });
      const selectedDriver = selected.stdout.trim();
      if (selectedDriver === "") throw new Error("linker driver reported no effective clang");
      effectiveDriverIdentity = platformLinkerIdentity(env, selectedDriver);
    } catch {
      // A driver that cannot expose its effective clang may still link correctly,
      // but the trusted default cannot safely address an existing early
      // executable entry. Explicit drivers never publish complete executables,
      // so their own file identity remains a sufficient stable partial-cache key.
      effectiveDriverIdentity =
        env["SCRIPTC_LINKER"] === undefined
          ? `<unavailable:${linker}:${randomUUID()}>`
          : `<unavailable:${linker}>`;
    }
  }
  // `-fuse-ld=lld` is chosen from the files around the driver, not from the
  // environment: an ld.lld appearing or disappearing changes the link line
  // while PATH and the driver file stay the same. Without lld the driver runs
  // the linker program it reports, and that program is resolved on PATH at
  // link time, so its own identity is recorded as well.
  const lldFile =
    process.platform === "linux" && !selection.nativeHostDriver
      ? resolvedLldFile(linker, env)
      : null;
  const lldIdentity = process.platform === "linux" ? (lldFile ?? "<no-ld.lld>") : "<not-linux>";
  const defaultLinkerLinkIdentity =
    process.platform !== "linux"
      ? "<not-linux>"
      : lldFile !== null
        ? "<lld-selected>"
        : await defaultLinkerIdentity(linker, env);
  const hash = createHash("sha256")
    .update("executable-linker-environment-v4\0")
    .update(toolchainEnvironmentFingerprint(env))
    .update("\0")
    .update(linkerIdentity)
    .update("\0")
    .update(effectiveDriverIdentity)
    .update("\0")
    .update(lldIdentity)
    .update("\0")
    .update(defaultLinkerLinkIdentity)
    .update("\0");
  for (const name of ["PATH", "SCRIPTC_TEST_RUNTIME_SRC_DIR"] as const) {
    const value = env[name];
    hash
      .update(name)
      .update(value === undefined ? "\0unset\0" : "\0set\0")
      .update(value ?? "")
      .update("\0");
  }
  return hash.digest("hex");
}

/** Whether the object-only linker route can publish a whole executable cache
 * entry. A caller-selected SCRIPTC_LINKER may be a wrapper with hidden
 * inputs, so only the environment's own driver is considered. */
export function platformLinkerSupportsPersistentCache(
  env: NodeJS.ProcessEnv = process.env,
  target?: Pick<NativeLinkPlan["target"], "platform" | "defaultLinker">,
): boolean {
  // The final cache entry is keyed on the driver's file identity and, before
  // publication, linkNativeExecutable snapshots the driver, the linker it
  // selects and every input the link opened. On Darwin that proof is only
  // trusted for the Apple system shim, which is a stable front door to the
  // active SDK. On Linux the driver may sit in any prefix and the proof
  // covers it directly, so any resolved driver file is accepted.
  const platform = target?.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "linux") return false;
  if (env["SCRIPTC_LINKER"] !== undefined) return false;
  if (!toolchainEnvironmentCachePolicy(env).completeArtifacts) return false;
  const program = resolvePlatformLinkerProgram(env);
  if (program === null) return false;
  if (platform !== "linux") return program.path.startsWith("/usr/bin/clang");
  // A program file's own bytes describe what it runs, so its identity is a
  // cache key. A script is not: the interpreter and whatever the script
  // decides at run time (injected linker options, environment) stay outside
  // the file, so a warm build would restore an executable linked under an
  // earlier configuration. The driver and, when `-fuse-ld=lld` selects one,
  // the linker program must both be program files.
  if (!programIsSelfContained(program.path)) return false;
  const lld = resolvedLldFile(program.path, env);
  return lld === null || programIsSelfContained(lld);
}

async function snapshotDependencies(paths: readonly string[]): Promise<NativeArtifactDependency[]> {
  const { lstat, realpath } = await import("node:fs/promises");
  return Promise.all(
    [...new Set(paths.map((path) => resolve(path)))].sort().map(async (path) => {
      const info = await lstat(path);
      const kind = info.isFile() ? "file" : info.isDirectory() ? "directory" : "symlink";
      const dependency: NativeArtifactDependency = {
        path,
        kind,
        dev: Number(info.dev),
        ino: Number(info.ino),
        size: Number(info.size),
        mtimeMs: Number(info.mtimeMs),
        ctimeMs: Number(info.ctimeMs),
      };
      if (kind === "symlink") {
        const targetPath = await realpath(path);
        const target = await stat(path);
        const targetKind = target.isFile() ? "file" : target.isDirectory() ? "directory" : null;
        if (targetKind === null) throw new Error(`unsupported linker dependency: ${path}`);
        dependency.targetPath = targetPath;
        dependency.targetKind = targetKind;
        dependency.targetDev = Number(target.dev);
        dependency.targetIno = Number(target.ino);
        dependency.targetSize = Number(target.size);
        dependency.targetMtimeMs = Number(target.mtimeMs);
        dependency.targetCtimeMs = Number(target.ctimeMs);
      }
      return dependency;
    }),
  );
}

/** Resolve platform SDK/CRT inputs from the actual object-only link line.
 *
 * This intentionally avoids native compiler's C-driver probe: the program
 * object and staged runtime pack already give the linker everything it needs
 * for a faithful dry/trace link.  Besides keeping the Phase 5 boundary
 * honest, this observes driver options injected only at link time. */
async function objectLinkerDependencyPaths(
  linker: string,
  args: readonly string[],
  cwd: string,
  excludedRoots: readonly string[],
  toolPaths: readonly string[],
): Promise<string[]> {
  const [reportedLinker, dryRun, trace] = await Promise.all([
    execFileAsync(linker, ["-print-prog-name=ld"], { cwd, maxBuffer: 16 * 1024 * 1024 }),
    execFileAsync(linker, [...args, "-###"], { cwd, maxBuffer: 32 * 1024 * 1024 }),
    execFileAsync(linker, [...args, "-Wl,-t"], { cwd, maxBuffer: 32 * 1024 * 1024 }),
  ]);
  // The driver and the linker program it selects are link inputs that neither
  // the dry run nor the trace lists.
  const paths = new Set<string>(toolPaths);
  const add = async (reported: string): Promise<void> => {
    const candidate = reported.trim();
    if (candidate === "") return;
    // A bare program name is looked up on PATH exactly as the driver did.
    const path = candidate.includes("/")
      ? resolve(cwd, candidate)
      : resolveCommandFile(candidate, process.env);
    if (path === null) return;
    const info = await stat(path).catch(() => null);
    if (info?.isFile()) paths.add(path);
  };
  await add(reportedLinker.stdout.trim());
  for (const path of await parseLinkTraceFiles(
    `${dryRun.stdout}\n${dryRun.stderr}`,
    cwd,
    cwd,
    true,
  ))
    paths.add(path);
  for (const path of await parseLinkTraceFiles(`${trace.stdout}\n${trace.stderr}`, cwd, cwd))
    paths.add(path);
  const normalizedRoots = excludedRoots.map((root) => resolve(root));
  return [...paths]
    .filter(
      (path) =>
        !normalizedRoots.some(
          (root) => path === root || path.startsWith(`${root}/`) || path.startsWith(`${root}\\`),
        ),
    )
    .sort();
}

/** Install the selected runtime pack's RUN-time data files (ICU's
 * icudt78l.dat) beside the executable that links them. The compiler's link
 * step is the only moment the executable's directory is known, and a data
 * file next to the binary is what the runtime looks for first.
 *
 * A file already present at the pinned size is left alone: the pack ships
 * one data set per file name, and re-copying 11.1 MiB on every build would
 * be pure cost. The copy is atomic (private temporary, then rename) so two
 * concurrent builds of the same program never observe a partial file. */
export async function installRuntimeDataFiles(
  selection: RuntimePackSelection,
  outputPath: string,
): Promise<void> {
  if (selection.dataFiles.length === 0) return;
  const outputDir = dirname(resolve(outputPath));
  for (const source of selection.dataFiles) {
    const destination = join(outputDir, basename(source));
    const sourceSize = (await stat(source)).size;
    const existing = await stat(destination).catch(() => null);
    if (existing?.isFile() && existing.size === sourceSize) continue;
    const temporary = join(
      outputDir,
      `.${basename(destination)}.scriptc-${process.pid}-${randomUUID()}`,
    );
    await copyFile(source, temporary);
    await rename(temporary, destination).catch(async () => {
      await rm(destination, { force: true });
      await rename(temporary, destination);
    });
  }
}

/** A driver the host cannot execute at all, rather than one that ran and
 * failed. `execFile` reports both as a rejected call; only a missing
 * executable says the build needs a tool this host does not have. */
function isMissingExecutable(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

/** What to install when a target's link driver cannot be spawned. A spawn
 * failure names only the driver (`spawn zig ENOENT`), which says neither
 * what the driver is used for nor where it comes from, so the message names
 * the target's requirement and the package that provides the driver. Null
 * for any other failure, whose own output is the useful report. */
export function missingLinkDriverMessage(
  error: unknown,
  linker: string,
  platform: NativeTargetPlatform,
): string | null {
  if (!isMissingExecutable(error)) return null;
  const driver = basename(linker.replace(/\\/g, "/")).replace(/\.exe$/i, "");
  let guidance: string;
  if (driver === "zig")
    guidance =
      platform === "win32"
        ? "Windows targets link with Zig, whose releases are a single zig.exe: download it from https://ziglang.org/download and put it on PATH."
        : "This target links with Zig: download it from https://ziglang.org/download and put zig on PATH.";
  else if (driver === "clang" || driver === "clang-cl")
    guidance =
      platform === "darwin"
        ? 'macOS targets link with the clang in Apple\'s Command Line Tools: install them with "xcode-select --install".'
        : platform === "win32"
          ? "Windows targets link with clang from the LLVM release: download it from https://releases.llvm.org and put clang.exe on PATH."
          : 'Linux targets link with clang, or with the host C compiler named by CC, cc or gcc when clang is absent: install clang with the distribution\'s package manager, for example "apt install clang".';
  else guidance = `Install ${driver} and put it on PATH.`;
  return (
    `cannot run the link driver "${linker}": the host has no ${driver} executable.\n` +
    `${guidance}\n` +
    "Set SCRIPTC_LINKER to use a different driver."
  );
}

/** Writes the program's start-up symbols for the linker's symbol ordering file
 * (function-layout.ts): lld places the input sections of the listed symbols
 * first, in this order. The list is the start-up section's functions followed
 * by the runtime-pack functions they call, whose code the module text cannot
 * section; naming them is what keeps that code with the start-up block instead
 * of a window of the pack per function. Returns no file when the plan has no
 * start-up symbols. */
async function startupOrderingFile(plan: NativeLinkPlan, dir: string): Promise<string | null> {
  if (plan.target.platform !== "linux" || plan.startupSymbols === undefined) return null;
  if (plan.startupSymbols.length === 0) return null;
  const path = join(dir, "startup-order.txt");
  await writeFile(path, plan.startupSymbols.map((symbol) => `${symbol}\n`).join(""));
  return path;
}

/** How much of a failed link's output the error report keeps. The link's
 * streams are drained as they arrive instead of being buffered up to a limit:
 * execFile's default 1 MiB buffer killed a linker that explained itself
 * verbosely, which surfaced as a failed lld link and a silent fallback to the
 * default linker instead of a link that succeeded. */
const LINK_FAILURE_OUTPUT_BYTES = 256 * 1024;

/** Runs one link, draining stdout and stderr. Resolves on success; rejects
 * with the process outcome and the tail of its output on failure. */
function runLinker(linker: string, args: readonly string[]): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(linker, args, { stdio: ["ignore", "pipe", "pipe"] });
    const keepTail = (text: string, chunk: string): string => {
      const next = text + chunk;
      return next.length > LINK_FAILURE_OUTPUT_BYTES
        ? next.slice(-LINK_FAILURE_OUTPUT_BYTES)
        : next;
    };
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout = keepTail(stdout, chunk);
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr = keepTail(stderr, chunk);
    });
    let settled = false;
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolvePromise();
        return;
      }
      const error = new Error(
        signal === null ? `linker exited with code ${code}` : `linker was killed by ${signal}`,
      );
      Object.assign(error, { stdout, stderr, code, signal });
      reject(error);
    });
  });
}

/** Whether a link that drops the ordering file is an error. CI requires the
 * driver's lld, which applies the order; a local build without it links with
 * the default linker and says so. CI is exported as `true` by GitHub Actions
 * and as `1` by the repository's sandbox test lanes, so both spellings count. */
export function runtimeSymbolOrderRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return env["SCRIPTC_CI"] === "1" || env["CI"] === "true" || env["CI"] === "1";
}

/** Reports a link that did not apply the symbol ordering file. The file is
 * what places the start-up symbols and the runtime code they call before a
 * window of the pack per function, so a link that silently used another
 * linker would lose that layout without saying so. */
function reportDroppedSymbolOrder(
  linker: string,
  orderingFile: string,
  reason: string,
  detail = "",
): void {
  const message =
    `the symbol ordering file ${orderingFile} was not applied: ${reason}. ` +
    `The symbols it names keep the linker's default order unless ${basename(linker)} links with lld.`;
  if (runtimeSymbolOrderRequired()) throw new CcCompileError(linker, detail, message);
  process.stderr.write(`scriptc: warning: ${message}\n`);
}

/** Extensions whose files the linker consumes as bytes: objects, static and
 * shared libraries, and linker scripts. Anything else may be source the
 * driver compiles, and a trace names the source but not the headers its
 * preprocessor opens, so a link that names one stays out of the executable
 * cache. This is an allowlist on purpose: a list of compiled-source
 * extensions cannot cover every language a driver accepts. */
const LINKABLE_INPUT = /\.(?:o|obj|lo|a|lib|so(?:\.\d+)*|dylib|dll|tbd|ld|lds|lscript)$/i;

/** Fills in the plan a bundled link runs, when the build chose one: the
 * default whenever the pack can serve every file the link names, and a forced
 * bundled link even when it cannot (which then reports why). Null keeps the
 * driver, either because bundled linking is off or because the caller
 * selected a driver with SCRIPTC_LINKER. */
async function bundledPlanFor(
  plan: NativeLinkPlan,
  replacements: Map<string, string>,
  explicitLinker: string | undefined,
  output: string,
  symbolOrderingFile: string | null,
): Promise<BundledLinkPlan | null> {
  const mode = bundledLinkerMode(process.env);
  if (mode === null)
    throw new NativeCodegenError("SC3002", "SCRIPTC_BUNDLED_LINKER must be auto, 1 or 0");
  if (mode === "off") return null;
  if (mode === "auto" && explicitLinker !== undefined) return null;
  // Outside Linux and macOS an automatic link keeps the driver it already
  // used when one is installed; bundled linking there is the fallback it was.
  if (
    mode === "auto" &&
    plan.target.platform !== "darwin" &&
    plan.target.platform !== "linux" &&
    resolveCommandFile(plan.target.defaultLinker, process.env) !== null
  )
    return null;
  const sysroot = plan.runtimePack.sysroot;
  const stagedSysroot =
    sysroot === undefined
      ? undefined
      : {
          ...sysroot,
          files: sysroot.files.map((file) => ({
            id: file.id,
            path: replacements.get(file.path) ?? file.path,
          })),
        };
  const frameworks: string[] = [];
  for (let index = 0; index < plan.driverFlags.length; index++)
    if (plan.driverFlags[index] === "-framework" && index + 1 < plan.driverFlags.length)
      frameworks.push(plan.driverFlags[++index]!);
  let refusal =
    stagedSysroot === undefined
      ? `the ${plan.target.name} runtime pack has no sysroot`
      : bundledLinkRefusal({
          target: plan.target,
          sysroot: stagedSysroot,
          inputs: [],
          output,
          optimization: plan.optimization,
          strip: plan.strip === true,
          staticLink: plan.staticLink === true,
          hugeText: plan.hugeText === true,
          profileLayout: plan.profileLayout === true,
          profileGenerate: plan.profileGenerate === true,
          systemLibraries: plan.systemLibraries,
          frameworks,
        });
  // An installation whose helper predates the in-process linker keeps the
  // driver under auto; a forced link reports the helper it needs instead.
  if (refusal === null && !(await resolveNativeHelperSupportsLinks(plan.target)))
    refusal = "the LLVM helper in this installation has no in-process linker; reinstall scriptc";
  // The plan's driver flags carry the Node-API export request (`-Wl,--export-dynamic-symbol=napi_*`),
  // which a bundled link has to honour because it builds its own argument list.
  const napi = plan.driverFlags.some((flag) => flag.includes("export-dynamic-symbol=napi_"));
  const driverFound =
    explicitLinker !== undefined ||
    resolveCommandFile(plan.target.defaultLinker, process.env) !== null;
  const decision = useBundledLinker({ env: process.env, driverFound, refusal });
  if (decision.error !== null) throw new NativeCodegenError("SC3002", decision.error);
  if (!decision.bundled || stagedSysroot === undefined) return null;
  return bundledLinkPlan({
    target: plan.target,
    sysroot: stagedSysroot,
    inputs: plan.inputs.map((input) => replacements.get(input) ?? input),
    output,
    optimization: plan.optimization,
    strip: plan.strip === true,
    staticLink: plan.staticLink === true,
    hugeText: plan.hugeText === true,
    profileLayout: plan.profileLayout === true,
    profileGenerate: plan.profileGenerate === true,
    systemLibraries: plan.systemLibraries,
    frameworks,
    ...(plan.driverFlags.includes("-Wl,--subsystem,windows")
      ? { windowsSubsystem: "gui" as const }
      : {}),
    ...(symbolOrderingFile === null ? {} : { symbolOrderingFile }),
    ...(napi ? { napi: true } : {}),
  });
}

/** Writes the .dSYM a development build keeps beside its executable. A host
 * without dsymutil still links; only the debug symbols are absent. */
async function installLinkedDarwinDebugSymbols(
  plan: NativeLinkPlan,
  linked: string,
): Promise<void> {
  try {
    await createDarwinDebugSymbols(linked);
    await installDarwinDebugSymbols(await readDarwinDebugSymbols(linked), plan.outputPath);
  } catch (error) {
    if (!isMissingExecutable(error)) {
      const detail = subprocessFailureDetail(error);
      throw new CcCompileError(
        "dsymutil",
        detail,
        `dsymutil failed to collect the debug symbols for ${basename(plan.outputPath)}:\n${detail}`,
      );
    }
  }
}

/** Runs a bundled link on the installed helper and publishes its output. */
async function linkBundled(
  plan: NativeLinkPlan,
  bundled: BundledLinkPlan,
  privateOut: string,
): Promise<void> {
  const helper = await resolveNativeHelperExecutable(plan.target);
  try {
    await execFileAsync(helper, ["link", bundled.flavor, "--", ...bundled.args], {
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (error) {
    const detail = subprocessFailureDetail(error);
    throw new CcCompileError(
      helper,
      detail,
      `the LLVM helper failed linking ${basename(plan.outputPath)} from the precompiled runtime pack.\n${detail}`,
    );
  }
  const output = await stat(privateOut);
  if (!output.isFile() || output.size === 0) throw new Error("linker produced no executable");
  if (plan.hugeText === true) rewriteHugeTextExecutable(privateOut);
  if (plan.darwinDebugSymbols) await installLinkedDarwinDebugSymbols(plan, privateOut);
  await rename(privateOut, plan.outputPath).catch(async () => {
    await rm(plan.outputPath, { force: true });
    await rename(privateOut, plan.outputPath);
  });
  await installRuntimeDataFiles(plan.runtimePack, plan.outputPath);
  if (plan.target.platform === "darwin" && !plan.darwinDebugSymbols)
    await rm(`${plan.outputPath}.dSYM`, { recursive: true, force: true });
}

/** Whether the process already warned that a link fell back from lld. One
 * warning per build is enough to make the size cost visible. */
let warnedAboutLldFallback = false;

/** Warns once that a link used the driver's default linker instead of lld,
 * which produces much larger executables. */
function warnLldFallback(reason: string): void {
  if (warnedAboutLldFallback) return;
  warnedAboutLldFallback = true;
  process.stderr.write(lldFallbackWarning(reason));
}

export async function linkNativeExecutable(
  plan: NativeLinkPlan,
  options: {
    linker?: string;
    onArtifactReady?: (artifact: ValidatedNativeArtifact) => Promise<void>;
  } = {},
): Promise<void> {
  const selected = options.linker ?? process.env["SCRIPTC_LINKER"];
  const explicitLinker = selected === "" ? undefined : selected;
  // Without a caller-chosen driver the target's own driver is tried first,
  // then the host C compiler: a Linux image with gcc and no clang links its
  // own target instead of failing with a driver it cannot start.
  const fallback =
    explicitLinker === undefined ? selectPlatformLinker(process.env, plan.target) : null;
  const linker = explicitLinker ?? fallback?.linker ?? plan.target.defaultLinker;
  // The host C compiler links its own target, so the target-only `-target`
  // pair leaves the link line it gets.
  const nativeHostDriver = fallback?.nativeHostDriver === true;
  // ld64 derives an ad-hoc signature identifier from the output basename.
  // Keep that basename caller-visible while a private sibling directory gives
  // the link its own inode and preserves an atomic same-filesystem install.
  const privateOutRoot = await mkdtemp(
    join(dirname(plan.outputPath), ".scriptc-runtime-pack-link-"),
  );
  const privateOut = join(privateOutRoot, basename(plan.outputPath));
  const linkMap = join(privateOutRoot, "link.map");
  const writesLinkMap =
    staticLinkMapArgs(plan.target, plan.staticLink === true, linkMap).length !== 0;
  let stagedRoot: string | null = null;
  try {
    const staged = await stageRuntimePackArtifacts(plan.runtimePack);
    stagedRoot = staged.root;
    const startupOrder = await startupOrderingFile(plan, privateOutRoot);
    // A link with the helper's in-process lld names its startup files and C
    // library itself; the driver path below starts clang or zig instead.
    const bundled = await bundledPlanFor(
      plan,
      staged.replacements,
      explicitLinker,
      privateOut,
      startupOrder,
    );
    if (bundled !== null) {
      await linkBundled(plan, bundled, privateOut);
      return;
    }
    // Linux links with lld when the default driver finds it. A host C
    // compiler fallback does not select lld: -fuse-ld=lld is the clang
    // driver's option, and that driver is the one this host lacks.
    const lld =
      explicitLinker === undefined && !nativeHostDriver
        ? lldLinkerArgs(plan.target.platform, linker)
        : [];
    const zig = explicitLinker === undefined && plan.target.defaultLinker === "zig";
    // Zig targets link through Zig's own lld and never take the driver's
    // -fuse-ld path.
    const orderingUsesDriverLld = plan.target.defaultLinker !== "zig";
    // The order is applied only by lld. A link that cannot select it says so
    // instead of dropping the order silently.
    if (startupOrder !== null && orderingUsesDriverLld && lld.length === 0) {
      reportDroppedSymbolOrder(linker, startupOrder, `${basename(linker)} does not select lld`);
    }
    const linkArgs = (withLld: boolean, output = privateOut, map = linkMap): string[] => {
      const inputs = plan.inputs.map((input) => staged.replacements.get(input) ?? input);
      return [
        ...(explicitLinker === undefined ? plan.target.defaultLinkerArgs : []),
        ...(withLld ? lld : []),
        ...(withLld && startupOrder !== null
          ? [
              `-Wl,--symbol-ordering-file=${startupOrder}`,
              // A listed symbol this link does not include is not a problem
              // to report; the ordering still places the ones it does.
              "-Wl,--no-warn-symbol-ordering",
            ]
          : []),
        ...hugeTextLinkerArgs(plan.hugeText === true, (withLld && lld.length !== 0) || zig),
        ...(nativeHostDriver ? driverArgsWithoutTarget(plan.driverFlags) : plan.driverFlags),
        // The map is beside the output for the same reason the output moves:
        // both describe one link, and this call reads the map it wrote.
        ...staticLinkMapArgs(plan.target, plan.staticLink === true, map),
        ...(withLld ? inputs : inputsWithoutLld(plan.target, inputs)),
        ...systemLibraryLinkerArgs(plan.target, plan.systemLibraries),
        "-o",
        output,
      ];
    };
    // The driver binary and the lld that `-fuse-ld=lld` selects are consumed
    // outside the linker's own input list, so the proof names them directly.
    const linkTools = [
      resolveCommandFile(linker, process.env),
      lld.length === 0 ? null : resolvedLldFile(linker, process.env),
    ].filter((path): path is string => path !== null);
    // The pack snapshots bracket both verification passes and private staging;
    // the program-object snapshot begins before helper emission. Snapshot the
    // remaining cache-bearing inputs before the linker consumes them, then
    // require the complete set to remain stable through publication.
    const inheritedDependencies = [
      ...plan.runtimePack.sourceDependencies,
      ...plan.programObjectDependencies,
    ];
    const inheritedDependencyPaths = new Set(
      inheritedDependencies.map((dependency) => resolve(dependency.path)),
    );
    const additionalDependencyPaths = plan.dependencyPaths.filter(
      (path) => !inheritedDependencyPaths.has(resolve(path)),
    );
    // A probe must not produce the executable this call produces: `-###` is a
    // dry run only for some drivers (zig prints the link command and then runs
    // it), and a probe outlives the wait when a sibling probe fails first, so
    // a probe given the real output could link over it after the real link
    // finished. A probe names private paths instead, in a directory of its
    // own, with the output's own basename, which a driver may derive an
    // output identity from.
    const probeDependencies = async (): Promise<NativeArtifactDependency[]> => {
      // An input that is not a known object, archive or linker script may be
      // source the driver compiles, and its trace names the source but not
      // the headers its preprocessor read: a header edited after a publish
      // would leave the cached executable holding the old code. Such a link
      // keeps the executable out of the cache.
      if (plan.inputs.some((input) => !LINKABLE_INPUT.test(input)))
        throw new Error("link input is not a known object, archive or linker script");
      const probeOut = join(
        await mkdtemp(join(privateOutRoot, "probe-link-")),
        basename(plan.outputPath),
      );
      const toolchain = await objectLinkerDependencyPaths(
        linker,
        linkArgs(lld.length !== 0, probeOut, join(dirname(probeOut), "link.map")),
        privateOutRoot,
        [privateOutRoot, staged.root, ...plan.inputs],
        linkTools,
      );
      const inputs = [...toolchain, ...additionalDependencyPaths];
      // A trace lists the inputs the driver opened, not the files a linker
      // script adds or a thin archive's members. Snapshot those too, or the
      // proof would hold across a change the link read.
      const named = await namedLinkInputDependencies(inputs, {
        // The link runs in this process's working directory, which is what a
        // script's relative input names resolve against.
        cwd: process.cwd(),
        excludedRoots: [privateOutRoot, staged.root, ...plan.inputs],
      });
      return [...inheritedDependencies, ...(await snapshotDependencies([...inputs, ...named]))];
    };
    const preLinkDependencies =
      options.onArtifactReady === undefined ||
      !(await nativeArtifactDependenciesStillMatch(inheritedDependencies).catch(() => false))
        ? null
        : await probeDependencies().catch(() => null);
    const link = async (withLld: boolean): Promise<void> => {
      try {
        await runLinker(linker, linkArgs(withLld));
      } catch (error) {
        // Only the link invocation itself can report a driver the host lacks.
        // Everything after it fails with its own tool, whose name the message
        // must keep.
        const missing = missingLinkDriverMessage(error, linker, plan.target.platform);
        if (missing === null) throw error;
        throw new CcCompileError(linker, subprocessFailureDetail(error), missing);
      }
    };
    let linkedWithDefaultLinker = false;
    await link(lld.length !== 0).catch(async (error: unknown) => {
      // A failed link with lld runs again with the driver's default linker,
      // whose error (if any) is the one reported. That link line differs from
      // the one the pre-link proof describes, so the result is not published.
      // A driver the host cannot start is not retried, since the same command
      // cannot succeed.
      if (lld.length === 0 || error instanceof CcCompileError) throw error;
      warnLldFallback(`ld.lld failed (${lldFailureLine(subprocessFailureDetail(error))})`);
      await link(false);
      linkedWithDefaultLinker = true;
      // The ordering file named only lld's layout; this link did not use it.
      if (startupOrder !== null && orderingUsesDriverLld) {
        reportDroppedSymbolOrder(
          linker,
          startupOrder,
          "the lld link failed and the driver's default linker linked instead",
          subprocessFailureDetail(error),
        );
      }
    });
    const output = await stat(privateOut);
    if (!output.isFile() || output.size === 0) throw new Error("linker produced no executable");
    if (plan.hugeText === true) rewriteHugeTextExecutable(privateOut);
    if (writesLinkMap) {
      const refusal = staticExecutableRefusal(plan.target, true, await readFile(linkMap, "utf8"));
      if (refusal !== null) throw new NativeCodegenError("SC3002", refusal);
    }
    if (plan.darwinDebugSymbols) await installLinkedDarwinDebugSymbols(plan, privateOut);
    // A component target links exactly like its core target, then wraps the
    // linked module before anything observes or caches the output, so the
    // executable cache stores the component rather than the core module.
    if (plan.wasiComponent !== undefined) {
      await wrapWasiComponent({
        pack: plan.runtimePack,
        kind: plan.wasiComponent,
        modulePath: privateOut,
      });
    }
    if (plan.darwinDebugSymbols) {
      try {
        await createDarwinDebugSymbols(privateOut);
      } catch (error) {
        // The link succeeded and only the debug symbols are missing, so name
        // the tool that could not produce them rather than the driver.
        const detail = subprocessFailureDetail(error);
        throw new CcCompileError(
          "dsymutil",
          detail,
          `dsymutil failed to collect the debug symbols for ${basename(plan.outputPath)}:\n${detail}` +
            (isMissingExecutable(error)
              ? '\ndsymutil comes with Apple\'s developer tools: on macOS, install them with "xcode-select --install".'
              : ""),
        );
      }
      await installDarwinDebugSymbols(await readDarwinDebugSymbols(privateOut), plan.outputPath);
    }
    await rename(privateOut, plan.outputPath).catch(async () => {
      await rm(plan.outputPath, { force: true });
      await rename(privateOut, plan.outputPath);
    });
    await installRuntimeDataFiles(plan.runtimePack, plan.outputPath);
    if (plan.target.platform === "darwin" && !plan.darwinDebugSymbols) {
      await rm(`${plan.outputPath}.dSYM`, { recursive: true, force: true });
    }
    if (
      options.onArtifactReady !== undefined &&
      !linkedWithDefaultLinker &&
      preLinkDependencies !== null &&
      (await nativeArtifactDependenciesStillMatch(preLinkDependencies).catch(() => false))
    ) {
      // Record whether this link applied the ordering file it needed. A link
      // that could not select lld dropped it (CI already failed, and a local
      // build warned), so an entry it publishes must not answer a CI build
      // that requires the ordering.
      const symbolOrder =
        startupOrder === null || !orderingUsesDriverLld
          ? undefined
          : { required: true, applied: lld.length !== 0 };
      await options
        .onArtifactReady({
          dependencies: preLinkDependencies,
          ...(symbolOrder === undefined ? {} : { symbolOrder }),
        })
        .catch(() => undefined);
    }
  } catch (error) {
    if (
      error instanceof CcCompileError ||
      error instanceof RuntimePackError ||
      error instanceof NativeCodegenError
    )
      throw error;
    const detail = subprocessFailureDetail(error);
    throw new CcCompileError(
      linker,
      detail,
      `${linker} failed linking ${basename(plan.outputPath)} from the precompiled runtime pack.\n${detail}` +
        staticLinkFailureNote(plan.target, plan.staticLink === true),
    );
  } finally {
    await Promise.all([
      rm(privateOutRoot, { recursive: true, force: true }).catch(() => undefined),
      stagedRoot === null
        ? Promise.resolve()
        : rm(stagedRoot, { recursive: true, force: true }).catch(() => undefined),
    ]);
  }
}
