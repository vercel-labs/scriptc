#!/usr/bin/env node
/* Builds lld for the scriptc Linux packages.
 *
 *   node scripts/build-static-lld.mjs --source <llvm-project source> --output <path>
 *     [--llvm <LLVM install>] [--work <dir>] [--jobs N] [--thinlto]
 *   node scripts/build-static-lld.mjs --source <llvm-project source> --libraries
 *     --llvm <LLVM install> [--work <dir>] [--jobs N] [--thinlto]
 *
 * lld is built with LLVM_ENABLE_LIBXML2=OFF and without zlib or zstd.
 *
 * With --libraries the lldELF and lldCommon static libraries and the lld
 * headers are installed into the given LLVM install, for the
 * scriptc-llvm-codegen helper to link and call lld::elf::link in process.
 *
 * Without it, a self-contained ld.lld executable is written to --output. A
 * host's clang otherwise selects whatever ld.lld it finds; the official LLVM
 * release archive's ld.lld needs libxml2.so.2, and a host without it silently
 * falls back to GNU ld.
 *
 * A distribution built with LLVM_ENABLE_LTO=Thin holds bitcode archives;
 * --thinlto compiles lld the same way, which is both the smaller result and
 * the only way its libraries link there.
 */
import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
} from "node:fs";
import { cpus, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    source: { type: "string" },
    llvm: { type: "string" },
    output: { type: "string" },
    work: { type: "string" },
    libraries: { type: "boolean", default: false },
    jobs: { type: "string", default: String(cpus().length) },
    thinlto: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});
const usage =
  "Usage: node scripts/build-static-lld.mjs --source <llvm-project source> --output <path>\n" +
  "         [--llvm <LLVM install>] [--work <dir>] [--jobs N] [--thinlto]\n" +
  "       node scripts/build-static-lld.mjs --source <llvm-project source> --libraries\n" +
  "         --llvm <LLVM install> [--work <dir>] [--jobs N] [--thinlto]\n" +
  "With --llvm, lld links the given LLVM install's static libraries instead of\n" +
  "building LLVM from the source tree. With --libraries, lldELF/lldCommon and\n" +
  "the lld headers are installed into that install for in-process linking.\n" +
  "--work must name a new or empty directory; the default is a private\n" +
  "temporary directory.";
if (
  values.help ||
  values.source === undefined ||
  (values.libraries ? values.llvm === undefined : values.output === undefined)
) {
  console.log(usage);
  process.exit(values.help ? 0 : 2);
}
const source = resolve(values.source);
const install = values.llvm === undefined ? undefined : resolve(values.llvm);
const output = values.output === undefined ? undefined : resolve(values.output);
// Build directories hold a CMake cache and build files that CMake and Ninja
// execute; a fixed path under the system temporary directory could be planted
// by another local user. Without --work the directory is private
// (mkdtemp makes it 0700); a named one must be new or empty.
const explicitWork = values.work === undefined ? undefined : resolve(values.work);
const work = explicitWork ?? mkdtempSync(join(tmpdir(), "scriptc-static-lld-"));
if (explicitWork !== undefined) {
  if (existsSync(work)) {
    if (!lstatSync(work).isDirectory()) throw new Error(`--work ${work} is not a directory`);
    if (readdirSync(work).length > 0)
      throw new Error(`--work ${work} is not empty; pass a new directory`);
    chmodSync(work, 0o700);
  } else {
    mkdirSync(work, { recursive: true, mode: 0o700 });
  }
}
const build = join(work, "build");
if (!existsSync(join(source, "llvm", "CMakeLists.txt")))
  throw new Error(`${source} is not an llvm-project source tree`);
mkdirSync(build, { recursive: true, mode: 0o700 });
if (output !== undefined) mkdirSync(dirname(output), { recursive: true });

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status}`);
}

run("cmake", [
  "-S",
  install === undefined ? join(source, "llvm") : join(source, "lld"),
  "-B",
  build,
  "-G",
  "Ninja",
  "-DCMAKE_BUILD_TYPE=Release",
  ...(install === undefined
    ? ["-DLLVM_ENABLE_PROJECTS=lld", "-DLLVM_TARGETS_TO_BUILD=X86;AArch64;WebAssembly"]
    : [`-DLLVM_DIR=${join(install, "lib", "cmake", "llvm")}`]),
  "-DLLVM_ENABLE_ASSERTIONS=OFF",
  "-DLLVM_ENABLE_LIBXML2=OFF",
  "-DLLVM_ENABLE_ZLIB=OFF",
  "-DLLVM_ENABLE_ZSTD=OFF",
  "-DLLVM_ENABLE_TERMINFO=OFF",
  "-DLLVM_ENABLE_LIBEDIT=OFF",
  "-DLLVM_ENABLE_LIBPFM=OFF",
  "-DLLVM_ENABLE_BINDINGS=OFF",
  "-DLLVM_INCLUDE_TESTS=OFF",
  "-DLLVM_INCLUDE_EXAMPLES=OFF",
  "-DLLVM_INCLUDE_BENCHMARKS=OFF",
  "-DLLVM_INCLUDE_DOCS=OFF",
  "-DLLVM_INCLUDE_UTILS=OFF",
  "-DLLVM_BUILD_UTILS=OFF",
  "-DLLVM_BUILD_EXAMPLES=OFF",
  "-DLLVM_STATIC_LINK_CXX_STDLIB=ON",
  "-DZLIB_USE_STATIC_LIBS=ON",
  "-Dzstd_USE_STATIC_LIBS=ON",
  ...(values.thinlto
    ? [
        "-DLLVM_ENABLE_LTO=Thin",
        "-DLLVM_USE_LINKER=lld",
        "-DCMAKE_C_FLAGS=-flto=thin",
        "-DCMAKE_CXX_FLAGS=-flto=thin",
        "-DCMAKE_EXE_LINKER_FLAGS=-flto=thin",
      ]
    : []),
]);

if (values.libraries) {
  run("ninja", ["-C", build, "-j", values.jobs, "lldELF", "lldCommon"]);
  mkdirSync(join(install, "lib"), { recursive: true });
  for (const name of ["liblldELF.a", "liblldCommon.a"]) {
    const built = join(build, "lib", name);
    if (!existsSync(built)) throw new Error(`the lld build produced no ${built}`);
    copyFileSync(built, join(install, "lib", name));
  }
  cpSync(join(source, "lld", "include", "lld"), join(install, "include", "lld"), {
    recursive: true,
  });
  process.stdout.write(
    `installed lld libraries into ${install}: ` +
      ["liblldELF.a", "liblldCommon.a"]
        .map((name) => `${name} ${statSync(join(install, "lib", name)).size} B`)
        .join(", ") +
      "\n",
  );
} else {
  run("ninja", ["-C", build, "-j", values.jobs, "lld"]);
  const built = join(build, "bin", "ld.lld");
  if (!existsSync(built)) throw new Error(`the lld build produced no ${built}`);
  const strip = spawnSync("llvm-strip", ["--version"], { stdio: "ignore" });
  run(strip.error?.code === "ENOENT" ? "strip" : "llvm-strip", [built]);
  const destination = output;
  copyFileSync(built, destination);
  accessSync(destination, constants.X_OK);
  process.stdout.write(`built ${basename(destination)}: ${statSync(destination).size} bytes\n`);
}
