/* A bundled link has to produce the executable a clang+lld link produces:
 * the same ELF type, interpreter, dynamic libraries, hardening and glibc
 * symbol floor, and a size within 2%. These tests build the same program both
 * ways and compare the structure readelf reports. They run where the glibc
 * runtime pack (with its sysroot) and the LLVM helper are installed; the
 * toolchain-less container lane covers the case where clang is absent. */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const require = createRequire(import.meta.url);

const helperPackage = (() => {
  try {
    return require.resolve("@scriptc/llvm-linux-x64-gnu/package.json");
  } catch {
    return null;
  }
})();
const helper =
  helperPackage === null ? null : join(dirname(helperPackage), "bin", "scriptc-llvm-codegen");
const packRoot =
  helperPackage === null ? null : join(repoRoot, "packages", "runtime-linux-x64-gnu");
const sysroot = packRoot === null ? null : join(packRoot, "artifacts", "sysroot");
const clang = (() => {
  for (const directory of (process.env["PATH"] ?? "").split(":")) {
    const candidate = join(directory, "clang");
    if (candidate !== "" && existsSync(candidate)) return candidate;
  }
  return null;
})();
/** ld.lld beside clang or on PATH, so the driver link uses the same linker
 * engine a bundled link does. */
const ldLld =
  clang === null
    ? undefined
    : [dirname(clang), ...(process.env["PATH"] ?? "").split(":")]
        .map((directory) => join(directory, "ld.lld"))
        .find((candidate) => existsSync(candidate));
const supported =
  process.platform === "linux" &&
  process.arch === "x64" &&
  helper !== null &&
  existsSync(helper) &&
  sysroot !== null &&
  existsSync(join(sysroot, "Scrt1.o")) &&
  clang !== null &&
  ldLld !== undefined;

const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests/bundled-link-parity");
const HELLO = `console.log("hello", "world");\n`;

async function build(name: string, bundled: "0" | "1"): Promise<string> {
  const outDir = join(cacheDir, name);
  const sourcePath = join(outDir, "main.ts");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(sourcePath, HELLO);
  const saved = { ...process.env };
  process.env["SCRIPTC_BUNDLED_LINKER"] = bundled;
  process.env["SCRIPTC_NO_CACHE"] = "1";
  delete process.env["SCRIPTC_TARGET"];
  try {
    const result = await compile(sourcePath, {
      outPath: join(outDir, "program"),
      outDir,
      backend: "llvm",
    });
    if (!result.ok)
      throw new Error(
        result.diagnostics
          .map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`)
          .join("\n"),
      );
    return result.binaryPath;
  } finally {
    process.env = saved;
  }
}

async function readelf(flag: string, binary: string): Promise<string> {
  return (await execFileAsync("readelf", [flag, "--wide", binary], { encoding: "utf8" })).stdout;
}

async function structure(binary: string) {
  const [file, program, dynamic, versions] = await Promise.all([
    readelf("--file-header", binary),
    readelf("--program-headers", binary),
    readelf("--dynamic", binary),
    readelf("--version-info", binary),
  ]);
  const needed = [...dynamic.matchAll(/\(NEEDED\)[^\n]*\[([^\]]+)\]/g)].map((match) => match[1]!);
  const interpreter = /INTERP\s+0x[0-9a-f]+\s+0x[0-9a-f]+\s+0x[0-9a-f]+\s+0x([0-9a-f]+)/.exec(
    program,
  );
  const glibc = [...versions.matchAll(/GLIBC_(\d+)\.(\d+)/g)].map(
    (match) => Number(match[1]) * 100 + Number(match[2]),
  );
  return {
    type: /Type:\s+(\S+)/.exec(file)?.[1],
    needed: needed.sort(),
    hasInterp: program.includes("INTERP") || interpreter !== null,
    relro: program.includes("GNU_RELRO"),
    ehFrame: program.includes("GNU_EH_FRAME"),
    bindNow: /\(FLAGS\)[^\n]*BIND_NOW/.test(dynamic),
    now: /\(FLAGS_1\)[^\n]*NOW/.test(dynamic),
    maxGlibc: glibc.length === 0 ? 0 : Math.max(...glibc),
  };
}

test.runIf(supported)(
  "a bundled glibc link matches the clang+lld link's ELF structure",
  async () => {
    const driver = await build("driver", "0");
    const bundled = await build("bundled", "1");
    const [a, b] = await Promise.all([structure(driver), structure(bundled)]);
    expect(b).toEqual(a);
    expect(b.type).toBe("DYN");
    expect(b.hasInterp).toBe(true);
    expect(b.relro).toBe(true);
    expect(b.ehFrame).toBe(true);
    expect(b.bindNow).toBe(true);
    expect(b.now).toBe(true);
    // The pack's glibc 2.34 stubs cannot raise the floor the driver gives.
    expect(b.maxGlibc).toBeLessThanOrEqual(234);
    expect(a.maxGlibc).toBeLessThanOrEqual(234);
    // The runtime defines most of libm itself, so hello links libc only.
    expect(b.needed).toEqual(["libc.so.6"]);
    const sizes = await Promise.all(
      [driver, bundled].map(
        async (binary) => (await execFileAsync("stat", ["-c", "%s", binary])).stdout,
      ),
    );
    const [driverSize, bundledSize] = sizes.map(Number) as [number, number];
    expect(Math.abs(bundledSize - driverSize) / driverSize).toBeLessThan(0.02);
    for (const binary of [driver, bundled])
      expect((await execFileAsync(binary)).stdout).toBe("hello world\n");
  },
  120_000,
);
