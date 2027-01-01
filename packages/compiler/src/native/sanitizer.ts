import type { NativeOptimization } from "../backend/optimization.js";
import { SANITIZER_FLAG } from "../backend/sanitizer-checks.js";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { NativeCodegenError } from "../backend/native-codegen-core.js";
import { requireNativeArtifact, runNativeTool } from "../backend/native-tools.js";
import {
  runtimePackManifest,
  type NativeRuntimePack,
  type NativeRuntimeSelection,
} from "../backend/runtime-pack-native.js";
import {
  runtimePackFlavorKey,
  selectedRuntimeUnits,
  type RuntimePackManifest,
  type RuntimePackMode,
} from "../backend/runtime-pack-core.js";
import { LRE_SOURCES, zlibInputs, zstdInputs } from "../backend/vendor-inputs.js";
import { contentDigest, type NativeCache } from "./cache.js";
import type { NativeToolchain } from "./toolchain.js";

/** Sanitizers retain the documented external Clang requirement. Normal
 * builds use the installed precompiled runtime pack without compiling C. */
export function sanitizerDriver(toolchain: NativeToolchain): string {
  if (
    toolchain.target.platform !== process.platform ||
    toolchain.target.architecture !== process.arch ||
    toolchain.target.name.startsWith("ios-") ||
    toolchain.target.name.startsWith("android-")
  ) {
    throw new NativeCodegenError("SC3002", "--sanitize requires a native host target");
  }
  return process.env["SCRIPTC_CC"] ?? "clang";
}

export function sanitizerFlags(
  toolchain: NativeToolchain,
  optimization: NativeOptimization,
): string[] {
  return [
    "-target",
    toolchain.target.llvmTriple,
    optimization === "dev" ? "-O0" : "-O1",
    "-g",
    SANITIZER_FLAG,
  ];
}

function sourceFingerprint(root: string): string {
  const hash = createHash("sha256");
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (entry.name.startsWith(".")) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (/\.(?:c|h|inc|def)$/.test(entry.name))
        hash.update(path).update("\0").update(readFileSync(path)).update("\0");
    }
  };
  visit(join(root, "src"));
  visit(join(root, "vendor"));
  return hash.digest("hex");
}

/** The runtime units that include ICU's headers. */
const SCR_IN_INTL_UNITS = new Set(["scr_intl.c", "scr_intl_icu_system.c"]);

/** The include root of the ICU C API headers the pack ships for
 * scr_intl.c (manifest `headers`, all under `<root>/unicode/`), after each
 * header matches its recorded size and sha256. @scriptc/runtime's sources
 * carry no ICU headers, and a host's own ICU headers would bind another
 * release's versioned symbols. */
function icuIncludeRoot(selection: NativeRuntimeSelection, manifest: RuntimePackManifest): string {
  const headers = manifest.headers ?? [];
  if (headers.length === 0)
    throw new NativeCodegenError(
      "SC3003",
      "the runtime pack has no ICU headers, which a sanitized Intl build compiles scr_intl.c against; reinstall the runtime package",
    );
  const root = dirname(dirname(headers[0]!.path));
  for (const header of headers) {
    let bytes: Buffer | null = null;
    try {
      bytes = readFileSync(join(selection.root, header.path));
    } catch {
      bytes = null;
    }
    if (
      dirname(dirname(header.path)) !== root ||
      basename(dirname(header.path)) !== "unicode" ||
      bytes === null ||
      bytes.length !== header.size ||
      createHash("sha256").update(bytes).digest("hex") !== header.sha256
    )
      throw new NativeCodegenError(
        "SC3003",
        `runtime pack ICU header is missing or does not match its manifest: ${header.path}`,
      );
  }
  return join(selection.root, root);
}

/** The installed pack's matrix also selects sanitizer source units and
 * feature defines, keeping native and seed runtime reachability aligned. */
export function buildSanitizedRuntime(
  toolchain: NativeToolchain,
  selection: NativeRuntimeSelection,
  stage: string,
  mode: RuntimePackMode,
  cache: NativeCache | null,
): NativeRuntimePack {
  const driver = sanitizerDriver(toolchain);
  const sourceRoot = toolchain.runtimeSourceRoot;
  if (sourceRoot === undefined)
    throw new NativeCodegenError(
      "SC3003",
      "runtime development sources are missing from this installation",
    );
  const identity = JSON.parse(readFileSync(join(sourceRoot, "package.json"), "utf8")) as {
    name?: string;
    version?: string;
  };
  if (identity.name !== "@scriptc/runtime" || identity.version !== toolchain.compilerVersion) {
    throw new NativeCodegenError(
      "SC3003",
      "runtime development source version does not match this compiler",
    );
  }
  const sourceIdentity = sourceFingerprint(sourceRoot);
  const compilerIdentity = runNativeTool(driver, ["--version"]);
  // Runtime allocation and tracing are hot even when the caller skips
  // program optimization. Preserve ASan while keeping these small C units fast.
  const flags = [
    ...sanitizerFlags(toolchain, "release"),
    ...toolchain.target.runtimeCompileDefines.map((define) => "-D" + define),
  ];
  const src = join(sourceRoot, "src");
  const vendor = join(sourceRoot, "vendor");
  const quickjs = join(vendor, "quickjs-ng");
  const zlib = join(vendor, "zlib");
  const mbedtls = join(vendor, "mbedtls");
  const brotli = join(vendor, "brotli", "c");
  const zstd = join(vendor, "zstd");
  const manifest = runtimePackManifest(selection);
  const cacheIdentity = contentDigest(
    JSON.stringify({
      schema: 1,
      sourceIdentity,
      // The ICU headers are pack artifacts, outside the runtime sources.
      headers: (manifest.headers ?? []).map((header) => header.sha256),
      compilerIdentity,
      driver,
      target: toolchain.target,
      environment: process.env,
    }),
  );
  mkdirSync(stage, { recursive: true });
  const pending: { key: string; output: string }[] = [];
  const compile = (source: string, name: string, args: string[]): string => {
    const output = join(stage, name);
    const key = contentDigest(JSON.stringify({ cacheIdentity, source, args: [...flags, ...args] }));
    const cached = cache?.read("sanitizer", key);
    if (cached !== null && cached !== undefined) writeFileSync(output, cached);
    else {
      runNativeTool(driver, [...flags, ...args, "-c", source, "-o", output]);
      requireNativeArtifact(output);
      pending.push({ key, output });
    }
    return output;
  };
  const key = runtimePackFlavorKey(manifest, selection.flavor, mode);
  const flavor = manifest.flavors[key];
  if (flavor === undefined) throw new NativeCodegenError("SC3003", `runtime pack lacks ${key}`);
  const common = [
    "-std=c11",
    "-pthread",
    "-DSCR_RC_AUDIT",
    "-fno-math-errno",
    "-fno-strict-aliasing",
    "-Wno-deprecated-declarations",
    "-I",
    src,
    "-I",
    quickjs,
    "-I",
    zlib,
    "-I",
    join(mbedtls, "include"),
    "-I",
    join(brotli, "include"),
    "-I",
    join(zstd, "lib"),
    ...(toolchain.target.platform === "linux" ? ["-ffunction-sections", "-fdata-sections"] : []),
  ];
  // The units and variants the pack selection chose, compiled from source.
  const units = selectedRuntimeUnits(flavor, selection.selected.features);
  const icuInclude = units.some(({ source }) => SCR_IN_INTL_UNITS.has(source))
    ? ["-I", icuIncludeRoot(selection, manifest)]
    : [];
  const runtimeObjects = units.map(({ source, variant }) =>
    compile(join(src, source), source.replace(/\.c$/, ".o"), [
      ...common,
      ...(SCR_IN_INTL_UNITS.has(source) ? icuInclude : []),
      ...variant.defines.map((define) => "-D" + define),
    ]),
  );
  const archives: string[] = [];
  for (const archive of selection.selected.archives) {
    const name = basename(archive.path)
      .replace(/^libscriptc-/, "")
      .replace(/\.a$/, "");
    // ICU is the one vendored prerequisite this loop cannot rebuild: it is
    // C++, and its archive compiles with Zig's C++ driver (ensureIcuArchive
    // in backend/vendor-archives.ts) so it binds the packs' glibc floor —
    // not the sanitizer lane's C driver. It is also by far the largest
    // (~600 TUs), so instrumenting it would add a multi-minute C++ build to
    // the first Intl program in every sanitized lane. The pack's archive is
    // linked as shipped instead: this repository's ICU code (scr_intl.c)
    // still compiles instrumented with every other runtime unit, against
    // the ICU headers the pack ships beside the archive (icuIncludeRoot), and
    // AddressSanitizer's interceptors cover ICU's allocations. The pack is
    // installed beside the sources, not an evictable cache, so the path can
    // be linked directly.
    if (name === "icu") {
      archives.push(join(selection.root, archive.path));
      continue;
    }
    if (name === "mlkem") {
      // ML-KEM is one source compiled once per parameter set, the way the
      // pack builds it (packages/runtime-pack-common's mlkemArchive), so it
      // cannot ride the loop below's one args list per archive.
      const directory = join(vendor, "mlkem-native");
      const levels = [
        [512, "mlkem512", "MLK_CONFIG_MULTILEVEL_NO_SHARED"],
        [768, "mlkem768", "MLK_CONFIG_MULTILEVEL_WITH_SHARED"],
        [1024, "mlkem1024", "MLK_CONFIG_MULTILEVEL_NO_SHARED"],
      ] as const;
      const objects = levels.map(([set, level, shared]) =>
        compile(join(directory, "mlkem_native.c"), `mlkem-${level}.o`, [
          "-std=c11",
          "-I",
          directory,
          "-I",
          join(directory, "src"),
          "-DMLK_CONFIG_NO_RANDOMIZED_API",
          `-DMLK_CONFIG_PARAMETER_SET=${set}`,
          "-DMLK_CONFIG_MULTILEVEL_BUILD",
          `-D${shared}`,
        ]),
      );
      const output = join(stage, "libscriptc-mlkem.a");
      runNativeTool(
        toolchain.archiver ?? "ar",
        [...(toolchain.archiverArgs ?? []), "rcs", output, ...objects],
        undefined,
        { ...process.env, ZERO_AR_DATE: "1" },
      );
      requireNativeArtifact(output);
      archives.push(output);
      continue;
    }
    let sources: readonly string[];
    let directory: string;
    let args: string[];
    if (name === "libregexp") {
      sources = LRE_SOURCES;
      directory = quickjs;
      args = ["-std=c11", "-I", quickjs];
    } else if (name === "zlib") {
      const inputs = zlibInputs(toolchain.target.llvmTriple);
      sources = inputs.sources;
      directory = zlib;
      args = ["-std=c11", ...inputs.defines.map((define) => "-D" + define), "-I", zlib];
    } else if (name === "mbedtls") {
      directory = join(mbedtls, "library");
      sources = readdirSync(directory)
        .filter((file) => file.endsWith(".c") && !file.startsWith("."))
        .sort();
      args = ["-std=c11", "-I", join(mbedtls, "include"), "-I", directory];
    } else if (name === "brotli") {
      directory = brotli;
      sources = ["common", "dec", "enc"]
        .flatMap((dir) =>
          readdirSync(join(brotli, dir))
            .filter((file) => file.endsWith(".c") && !file.startsWith("."))
            .map((file) => `${dir}/${file}`),
        )
        .sort();
      args = ["-std=c11", "-I", join(brotli, "include")];
    } else if (name === "zstd") {
      const inputs = zstdInputs(toolchain.target.llvmTriple);
      directory = join(zstd, "lib");
      sources = inputs.sources;
      args = ["-std=c11", ...inputs.defines.map((define) => "-D" + define), "-I", directory];
    } else throw new NativeCodegenError("SC3003", `unsupported runtime vendor archive: ${name}`);
    const objects = sources.map((source) =>
      compile(
        join(directory, source),
        name + "-" + source.replaceAll("/", "-").replace(/\.c$/, ".o"),
        args,
      ),
    );
    const output = join(stage, "libscriptc-" + name + ".a");
    runNativeTool(
      toolchain.archiver ?? "ar",
      [...(toolchain.archiverArgs ?? []), "rcs", output, ...objects],
      undefined,
      { ...process.env, ZERO_AR_DATE: "1" },
    );
    requireNativeArtifact(output);
    archives.push(output);
  }
  if (
    sourceFingerprint(sourceRoot) !== sourceIdentity ||
    runNativeTool(driver, ["--version"]) !== compilerIdentity
  ) {
    throw new NativeCodegenError(
      "SC3004",
      "runtime sources or sanitizer compiler changed during the build; retry",
    );
  }
  for (const item of pending) cache?.write("sanitizer", item.key, readFileSync(item.output));
  return { runtimeObjects, archives, systemLibraries: selection.selected.systemLibraries };
}
