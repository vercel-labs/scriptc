/* The C library files a scriptc build needs to link an executable without a
 * system compiler: the startup object, the libc and libm the runtime calls,
 * and the static compiler-rt and unwinder archives. Zig builds the exact set
 * for the pack's target (and its glibc version floor); this module asks Zig
 * for the link line it would use, then copies and strips those files into the
 * pack, where the compiler finds them in runtime-pack.json's `sysroot`. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The C library versions the packs promise: the glibc floor the compiler
 * declares (targets.ts) and the musl release line. */
export const SYSROOT_VERSIONS = { glibc: "2.34", musl: "1.2" };

/** The program interpreter each GNU architecture names. */
const INTERPRETERS = {
  x64: "/lib64/ld-linux-x86-64.so.2",
  arm64: "/lib/ld-linux-aarch64.so.1",
};

/* Zig names the startup object `crt1.o`; a glibc executable links the
 * position-independent `Scrt1.o`, so the pack stores it under that name. */
const GLIBC_INPUTS = [
  ["crt1.o", "Scrt1.o"],
  ["libc.so.6", "libc.so.6"],
  ["libm.so.6", "libm.so.6"],
  ["libld.so.2", "libld.so.2"],
  ["libresolv.so.2", "libresolv.so.2"],
  ["libc_nonshared.a", "libc_nonshared.a"],
  ["libcompiler_rt.a", "libcompiler_rt.a"],
  ["libunwind.a", "libunwind.a"],
];

const MUSL_INPUTS = [
  ["crt1.o", "crt1.o"],
  ["rcrt1.o", "rcrt1.o"],
  ["libc.a", "libc.a"],
  ["libcompiler_rt.a", "libcompiler_rt.a"],
  // Zig's compiler_rt additions for musl (stack probes among them).
  ["libzigc.a", "libzigc.a"],
  ["libunwind.a", "libunwind.a"],
];

/** The probe sources: a C program that links the libc, libm and resolv stubs
 * a scriptc executable can reach, and a C++ program whose exception paths
 * make Zig emit its unwinder. */
const C_PROBE = `#include <math.h>
#include <stdio.h>
#include <string.h>
int main(void) {
  char buffer[32];
  snprintf(buffer, sizeof buffer, "%f", sin(1.0));
  return (int)strlen(buffer);
}
`;
const CXX_PROBE = `#include <stdexcept>
int main() {
  try {
    throw std::runtime_error("probe");
  } catch (const std::exception &) {
    return 0;
  }
}
`;

/** The `ld.lld` lines a verbose Zig link printed. */
function linkerLines(output) {
  return output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("ld.lld ") || line.startsWith("ld64.lld "));
}

function linkInputs(line) {
  return line
    .split(/\s+/)
    .slice(1)
    .filter((token) => !token.startsWith("-"));
}

/** Runs one Zig driver invocation with a private cache and returns the link
 * line's inputs. `driver` is `cc` or `c++`. */
async function probe({ zig, driver, targetArgs, source, output, extra = [], cache, cwd }) {
  const command = await run(zig, [driver, "-v", ...targetArgs, ...extra, source, "-o", output], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: cache },
  }).catch((error) => {
    const text = `${error.stdout ?? ""}${error.stderr ?? ""}`;
    throw new Error(
      `${zig} ${driver} could not build the sysroot probe for ${targetArgs.join(" ")}:\n${text.slice(-4000)}`,
    );
  });
  const lines = linkerLines(`${command.stdout}\n${command.stderr}`);
  if (lines.length === 0)
    throw new Error(`${zig} ${driver} printed no linker command for the sysroot probe`);
  // Zig prints cache paths relative to the directory it ran in when they are
  // under it.
  return lines.flatMap(linkInputs).map((path) => resolve(cwd, path));
}

/** The pinned LLVM strip: it understands every object format and target the
 * packs ship, so a pack cross-built on another architecture still strips.
 * SCRIPTC_LLVM_STRIP names it when it is not on PATH. */
function stripProgram() {
  return process.env["SCRIPTC_LLVM_STRIP"] ?? "llvm-strip";
}

/** Strips debug information from one object, shared object or archive.
 * llvm-strip keeps an archive's members and their order, duplicate names
 * included, where extracting by name would lose one of musl's two clone.o
 * members. */
async function stripDebug(source, destination) {
  await run(stripProgram(), ["--strip-debug", source, "-o", destination]).catch((error) => {
    const text = `${error.stdout ?? ""}${error.stderr ?? ""}`;
    throw new Error(
      `could not strip ${basename(source)} with ${stripProgram()}:\n${text.slice(-2000)}`,
    );
  });
}

async function sha256(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
}

/**
 * Builds the target's sysroot under `outputRoot` and returns the manifest
 * section that names it. The files are stripped of debug information and
 * hashed like the pack's other artifacts; the compiler verifies them before
 * a link.
 */
export async function buildLinuxSysroot({ zig, target, buildRoot, outputRoot }) {
  const libc = target.name.endsWith("-musl") ? "musl" : "glibc";
  const inputs = libc === "glibc" ? GLIBC_INPUTS : MUSL_INPUTS;
  const cache = join(buildRoot, "zig-sysroot-cache");
  const probeRoot = join(buildRoot, "zig-sysroot-probe");
  const sysrootRoot = join(outputRoot, "sysroot");
  await rm(sysrootRoot, { recursive: true, force: true });
  await mkdir(sysrootRoot, { recursive: true });
  await mkdir(probeRoot, { recursive: true });

  const targetArgs = ["-target", libc === "glibc" ? tripleForGlibc(target) : tripleForMusl(target)];

  const cSource = join(probeRoot, "probe.c");
  const cxxSource = join(probeRoot, "probe.cpp");
  await writeFile(cSource, C_PROBE);
  await writeFile(cxxSource, CXX_PROBE);
  const found = new Map();
  const collect = (paths) => {
    for (const path of paths) found.set(basename(path), path);
  };
  collect(
    await probe({
      zig,
      driver: "cc",
      targetArgs,
      source: cSource,
      output: join(probeRoot, "probe"),
      cache,
      cwd: probeRoot,
    }),
  );
  // libunwind comes from a link whose exception paths need it.
  collect(
    await probe({
      zig,
      driver: "c++",
      targetArgs,
      source: cxxSource,
      output: join(probeRoot, "probe-cxx"),
      cache,
      cwd: probeRoot,
    }),
  );
  if (libc === "musl" && !found.has("rcrt1.o")) {
    // A position-independent musl executable starts through rcrt1.o.
    collect(
      await probe({
        zig,
        driver: "cc",
        targetArgs,
        source: cSource,
        output: join(probeRoot, "probe-pie"),
        extra: ["-fPIE", "-pie"],
        cache,
        cwd: probeRoot,
      }),
    );
  }

  const files = [];
  for (const [input, name] of inputs) {
    const source = found.get(input);
    if (source === undefined)
      throw new Error(`Zig's link for ${target.name} does not name ${input}`);
    const destination = join(sysrootRoot, name);
    await stripDebug(source, destination);
    files.push({
      id: name,
      path: `artifacts/sysroot/${name}`,
      sha256: await sha256(destination),
      size: (await stat(destination)).size,
    });
  }
  await rm(probeRoot, { recursive: true, force: true });
  await rm(join(buildRoot, "zig-sysroot-cache"), { recursive: true, force: true });
  const interpreter = libc === "glibc" ? INTERPRETERS[target.architecture] : undefined;
  if (libc === "glibc" && interpreter === undefined)
    throw new Error(`no glibc program interpreter for ${target.architecture}`);
  return {
    libc,
    version: SYSROOT_VERSIONS[libc],
    ...(interpreter === undefined ? {} : { interpreter }),
    files,
  };
}

/** Zig's target name for the pack's GNU architecture and glibc floor. */
function tripleForGlibc(target) {
  const arch = target.architecture === "x64" ? "x86_64" : "aarch64";
  return `${arch}-linux-gnu.${SYSROOT_VERSIONS.glibc}`;
}

function tripleForMusl(target) {
  const arch = target.architecture === "x64" ? "x86_64" : "aarch64";
  return `${arch}-linux-musl`;
}
