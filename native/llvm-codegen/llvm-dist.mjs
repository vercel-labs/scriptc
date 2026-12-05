/* The LLVM distribution the Linux helpers link in releases: LLVM built from
 * the release sources with ThinLTO and with a profile of the helper's own
 * code generation (llvm.profdata.gz). scripts/build-llvm-dist.mjs builds it,
 * the llvm-dist workflow attaches it to the LLVM_DIST_TAG release of this
 * repository, and scripts/refresh-llvm-profile.mjs collects the profile. */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

export const LLVM_VERSION = "22.1.8";
/** The commit and repository the release archive was built from. lld writes
 * them into every executable's .comment, so a source-tarball build sets them
 * instead of leaving the line shorter than the release lld's. */
export const LLVM_REPOSITORY = "https://github.com/llvm/llvm-project";
export const LLVM_REVISION = "ca7933e47d3a3451d81e72ac174dcb5aa28b59d1";
/** The release of this repository that holds the distribution archives. A
 * new profile or LLVM version gets a new tag. */
export const LLVM_DIST_TAG = "llvm-22.1.8-pgo.1";
export const llvmProfile = fileURLToPath(new URL("./llvm.profdata.gz", import.meta.url));

/** The archive name for a Linux architecture (`x64` or `arm64`). */
export function llvmDistAsset(arch) {
  return `scriptc-llvm-${LLVM_VERSION}-linux-${arch}.tar.xz`;
}

/** Writes the uncompressed profile into `dir` and returns its path. */
export function writeLlvmProfile(dir, profile = llvmProfile) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "llvm.profdata");
  writeFileSync(path, gunzipSync(readFileSync(profile)));
  return path;
}

/** CMake arguments for an LLVM build with the helper's targets, static,
 * without tools or tests. `profile` builds with that indexed profile and
 * ThinLTO; `instrumented` builds the IR-instrumented libraries the profile
 * is collected with. clang and lld come from PATH and must be LLVM_VERSION,
 * since the profile's format and hashes follow the compiler. */
export function llvmCmakeArgs({ source, build, prefix, profile, instrumented, withLld = false }) {
  const version = execFileSync("clang", ["--version"], { encoding: "utf8" });
  if (!version.includes(`clang version ${LLVM_VERSION}`))
    throw new Error(`the LLVM distribution is built with clang ${LLVM_VERSION}; found ${version}`);
  return [
    "-S",
    join(source, "llvm"),
    "-B",
    build,
    "-G",
    "Ninja",
    "-DCMAKE_BUILD_TYPE=Release",
    `-DCMAKE_INSTALL_PREFIX=${prefix}`,
    `-DLLVM_FORCE_VC_REPOSITORY=${LLVM_REPOSITORY}`,
    `-DLLVM_FORCE_VC_REVISION=${LLVM_REVISION}`,
    "-DCMAKE_C_COMPILER=clang",
    "-DCMAKE_CXX_COMPILER=clang++",
    "-DLLVM_USE_LINKER=lld",
    "-DLLVM_TARGETS_TO_BUILD=X86;AArch64;WebAssembly",
    `-DLLVM_ENABLE_PROJECTS=${withLld ? "lld" : ""}`,
    "-DLLVM_ENABLE_ASSERTIONS=OFF",
    "-DLLVM_ENABLE_ZLIB=FORCE_ON",
    "-DLLVM_ENABLE_ZSTD=FORCE_ON",
    "-DLLVM_USE_STATIC_ZSTD=ON",
    "-DLLVM_ENABLE_TERMINFO=OFF",
    "-DLLVM_ENABLE_LIBXML2=OFF",
    "-DLLVM_ENABLE_LIBEDIT=OFF",
    "-DLLVM_ENABLE_LIBPFM=OFF",
    "-DLLVM_INCLUDE_TESTS=OFF",
    "-DLLVM_INCLUDE_EXAMPLES=OFF",
    "-DLLVM_INCLUDE_BENCHMARKS=OFF",
    "-DLLVM_INCLUDE_DOCS=OFF",
    "-DLLVM_BUILD_TOOLS=OFF",
    ...(instrumented ? ["-DLLVM_BUILD_INSTRUMENTED=IR", "-DLLVM_BUILD_RUNTIME=OFF"] : []),
    ...(profile ? ["-DLLVM_ENABLE_LTO=Thin", `-DLLVM_PROFDATA_FILE=${profile}`] : []),
  ];
}

/** Extra CMake arguments for a Linux helper package build. With
 * SCRIPTC_LLVM_THINLTO=1, LLVM_DIR names a distribution from
 * scripts/build-llvm-dist.mjs: its archives hold ThinLTO bitcode, so the
 * helper compiles and links with clang, lld and ThinLTO, and its own sources
 * use the same profile. SCRIPTC_LLVM_PROFILE_GENERATE=1 instruments the
 * helper's sources against an instrumented LLVM. */
export function helperLlvmDistArgs(build) {
  const args = [];
  if (process.env.SCRIPTC_LLVM_THINLTO === "1")
    args.push(
      "-DCMAKE_C_COMPILER=clang",
      "-DCMAKE_CXX_COMPILER=clang++",
      "-DSCRIPTC_LLVM_THINLTO=ON",
      `-DSCRIPTC_LLVM_PROFILE_USE=${writeLlvmProfile(build)}`,
    );
  else args.push("-DSCRIPTC_LLVM_THINLTO=OFF", "-DSCRIPTC_LLVM_PROFILE_USE=");
  if (process.env.SCRIPTC_LLVM_PROFILE_GENERATE === "1")
    args.push(
      "-DCMAKE_C_COMPILER=clang",
      "-DCMAKE_CXX_COMPILER=clang++",
      "-DSCRIPTC_LLVM_PROFILE_GENERATE=ON",
    );
  else args.push("-DSCRIPTC_LLVM_PROFILE_GENERATE=OFF");
  // SCRIPTC_EMBED_LLD=1 links lld's ELF driver into the helper. The lld
  // libraries and headers are installed beside the LLVM install named by
  // LLVM_DIR (scripts/build-static-lld.mjs --libraries). The option is a
  // CMake cache value, so every configure names it: a build directory first
  // configured with it on must not keep it on when the environment drops it.
  if (process.env.SCRIPTC_EMBED_LLD === "1") {
    const prefix = resolve(process.env.LLVM_DIR ?? "", "../../..");
    args.push(
      "-DSCRIPTC_EMBED_LLD=ON",
      `-DSCRIPTC_LLD_INCLUDE_DIR=${join(prefix, "include")}`,
      `-DSCRIPTC_LLD_LIBS=${join(prefix, "lib", "liblldELF.a")};${join(prefix, "lib", "liblldCommon.a")}`,
    );
  } else {
    args.push("-DSCRIPTC_EMBED_LLD=OFF", "-DSCRIPTC_LLD_INCLUDE_DIR=", "-DSCRIPTC_LLD_LIBS=");
  }
  return args;
}
