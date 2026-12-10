/* The C library files a scriptc build needs to link an executable without a
 * system compiler: the startup object, the libc and libm the runtime calls,
 * and the static compiler-rt and unwinder archives. Zig builds the exact set
 * for the pack's target (and its glibc version floor); this module asks Zig
 * for the link line it would use, then copies and strips those files into the
 * pack, where the compiler finds them in runtime-pack.json's `sysroot`. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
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

/** The linker command lines a verbose Zig link printed. */
function linkerLines(output) {
  const prefixes = ["ld.lld ", "ld64.lld ", "lld-link ", "zig ld "];
  return output.split(/\r?\n/).filter((line) => prefixes.some((prefix) => line.startsWith(prefix)));
}

function linkInputs(line) {
  const tokens = line.trim().split(/\s+/);
  // A Mach-O link runs `zig ld <ld64 arguments>`.
  const rest = tokens[0] === "zig" && tokens[1] === "ld" ? tokens.slice(2) : tokens.slice(1);
  return rest.filter((token) => !token.startsWith("-"));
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

/** Strips debug information from one object or shared object. Packs build on
 * a runner of their own architecture, whose strip understands the objects
 * Zig emits for the pack's target. */
async function stripDebug(source, destination) {
  const detail = (error) => `${error.stdout ?? ""}${error.stderr ?? ""}`;
  // LLVM's strip understands every object format the packs ship and keeps
  // COFF addrsig tables consistent; the host strip is the fallback.
  try {
    await run("llvm-strip", ["--strip-debug", source, "-o", destination]);
    return;
  } catch (error) {
    if (!/ENOENT/.test(detail(error))) {
      await run("strip", ["--strip-debug", source, "-o", destination]).catch((fallback) => {
        throw new Error(`could not strip ${basename(source)}:\n${detail(fallback).slice(-2000)}`);
      });
      return;
    }
  }
  await run("strip", ["--strip-debug", source, "-o", destination]).catch((error) => {
    throw new Error(`could not strip ${basename(source)}:\n${detail(error).slice(-2000)}`);
  });
}

/** Strips an archive's members. Its members can live in separate Zig cache
 * directories, which a host strip cannot rewrite in place, so each is
 * extracted, stripped, and written back in the archive's own member order. */
async function stripArchive(zig, source, destination, scratch) {
  const names = (await run(zig, ["ar", "t", source])).stdout
    .split(/\r?\n/)
    .filter((name) => name !== "")
    .map((name) => basename(name));
  const dir = await mkdtemp(join(scratch, "archive-"));
  try {
    await run(zig, ["ar", "x", source], { cwd: dir });
    for (const name of names) {
      // An import library also carries the DLL's name as a member; only the
      // COFF object members have debug information to remove.
      if (!/\.(?:o|obj)$/i.test(name)) continue;
      const member = join(dir, name);
      // A COFF addrsig table indexes the symbol table, which stripping
      // rewrites; dropping the table keeps the object linkable.
      const copy = `${member}.addrsig`;
      await run("llvm-objcopy", ["--remove-section=.llvm_addrsig", member, copy])
        .then(() => rename(copy, member))
        .catch(() => undefined);
      const stripped = `${name}.stripped`;
      await stripDebug(member, join(dir, stripped));
      await rename(join(dir, stripped), member);
    }
    await run(zig, ["ar", "rcs", destination, ...names], { cwd: dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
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
    if (name.endsWith(".a")) await stripArchive(zig, source, destination, probeRoot);
    else await stripDebug(source, destination);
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

/** Zig's library directory, where the Darwin SDK stub lives. */
async function zigLibDir(zig) {
  const { stdout } = await run(zig, ["env"]);
  const match = /\.lib_dir\s*=\s*"([^"]+)"/.exec(stdout);
  if (match === null) throw new Error(`could not read zig's lib directory from \`${zig} env\``);
  return match[1];
}

/** The Mach-O sysroot: the Darwin SDK's linker stub and compiler-rt. Zig's
 * libSystem.tbd is the MIT-licensed stub it ships instead of Apple's SDK. */
async function buildDarwinSysroot({ zig, target, buildRoot, outputRoot }) {
  const architecture = target.architecture === "x64" ? "x86_64" : "aarch64";
  const cache = join(buildRoot, "zig-sysroot-cache");
  const probeRoot = join(buildRoot, "zig-sysroot-probe");
  const sysrootRoot = join(outputRoot, "sysroot");
  await rm(sysrootRoot, { recursive: true, force: true });
  await mkdir(sysrootRoot, { recursive: true });
  await mkdir(probeRoot, { recursive: true });
  const targetArgs = ["-target", `${architecture}-macos.${target.minimum_os}`];
  const cSource = join(probeRoot, "probe.c");
  const cxxSource = join(probeRoot, "probe.cpp");
  await writeFile(cSource, C_PROBE);
  await writeFile(cxxSource, CXX_PROBE);
  const found = new Map();
  for (const probeSpec of [
    { driver: "cc", source: cSource, output: join(probeRoot, "probe") },
    { driver: "c++", source: cxxSource, output: join(probeRoot, "probe-cxx") },
  ]) {
    for (const path of await probe({
      zig,
      driver: probeSpec.driver,
      targetArgs,
      source: probeSpec.source,
      output: probeSpec.output,
      cache,
      cwd: probeRoot,
    }))
      found.set(basename(path), path);
  }
  const compilerRt = found.get("libcompiler_rt.a");
  if (compilerRt === undefined)
    throw new Error(`Zig's link for ${target.name} does not name libcompiler_rt.a`);
  const tbd = join(await zigLibDir(zig), "libc", "darwin", "libSystem.tbd");
  const files = [];
  const tbdDestination = join(sysrootRoot, "libSystem.tbd");
  await writeFile(tbdDestination, await readFile(tbd));
  files.push({
    id: "libSystem.tbd",
    path: "artifacts/sysroot/libSystem.tbd",
    sha256: await sha256(tbdDestination),
    size: (await stat(tbdDestination)).size,
  });
  const compilerRtDestination = join(sysrootRoot, "libcompiler_rt.a");
  await stripArchive(zig, compilerRt, compilerRtDestination, probeRoot);
  files.push({
    id: "libcompiler_rt.a",
    path: "artifacts/sysroot/libcompiler_rt.a",
    sha256: await sha256(compilerRtDestination),
    size: (await stat(compilerRtDestination)).size,
  });
  await rm(probeRoot, { recursive: true, force: true });
  await rm(cache, { recursive: true, force: true });
  return { libc: "darwin", version: target.minimum_os, files };
}

/** The Windows MinGW/UCRT sysroot: the start-up object, the MinGW runtime,
 * compiler-rt, and the UCRT and Win32 import libraries the runtime links. */
async function buildWindowsSysroot({ zig, target, buildRoot, outputRoot }) {
  const cache = join(buildRoot, "zig-sysroot-cache");
  const probeRoot = join(buildRoot, "zig-sysroot-probe");
  const sysrootRoot = join(outputRoot, "sysroot");
  await rm(sysrootRoot, { recursive: true, force: true });
  await mkdir(sysrootRoot, { recursive: true });
  await mkdir(probeRoot, { recursive: true });
  const cSource = join(probeRoot, "probe.c");
  await writeFile(cSource, C_PROBE);
  const inputs = await probe({
    zig,
    driver: "cc",
    targetArgs: ["-target", "x86_64-windows-gnu"],
    source: cSource,
    output: join(probeRoot, "probe.exe"),
    // Every import library the runtime's systemLibraries can ask for.
    extra: ["-liphlpapi", "-lws2_32", "-ladvapi32", "-lbcrypt", "-lcrypt32"],
    cache,
    cwd: probeRoot,
  });
  const files = [];
  const seen = new Set();
  // Import libraries carry a linker index that a strip/re-archive cycle does
  // not preserve; only the MinGW runtime archives are rebuilt.
  const strippedArchives = new Set(["libmingw32.lib", "zigc.lib", "compiler_rt.lib"]);
  for (const source of inputs) {
    const name = basename(source);
    // The probe's own object and the sanitizer archive are not link inputs of
    // a scriptc executable.
    if (!name.endsWith(".lib") && !name.endsWith(".obj")) continue;
    if (name.startsWith("probe") || name === "ubsan_rt.lib" || name === "w.lib") continue;
    if (seen.has(name)) continue;
    seen.add(name);
    const destination = join(sysrootRoot, name);
    if (name.endsWith(".lib")) {
      if (strippedArchives.has(name)) await stripArchive(zig, source, destination, probeRoot);
      else await writeFile(destination, await readFile(source));
    } else await stripDebug(source, destination);
    files.push({
      id: name,
      path: `artifacts/sysroot/${name}`,
      sha256: await sha256(destination),
      size: (await stat(destination)).size,
    });
  }
  if (!seen.has("crt2.obj") || !seen.has("libmingw32.lib") || !seen.has("compiler_rt.lib"))
    throw new Error(`Zig's link for ${target.name} does not name the MinGW startup files`);
  await rm(probeRoot, { recursive: true, force: true });
  await rm(cache, { recursive: true, force: true });
  return { libc: "ucrt", version: "10.0", files };
}

/** Builds the sysroot for a pack target's object format. */
export async function buildSysroot(options) {
  switch (options.target.object_format) {
    case "elf":
      return buildLinuxSysroot(options);
    case "macho":
      return buildDarwinSysroot(options);
    case "coff":
      return buildWindowsSysroot(options);
    default:
      throw new Error(`no sysroot for ${options.target.name}`);
  }
}
