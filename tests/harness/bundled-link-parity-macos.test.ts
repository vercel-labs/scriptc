/* A bundled macOS link has to produce the executable a clang+ld64 link
 * produces: LC_BUILD_VERSION minos 14.0, LC_MAIN, only libSystem.B.dylib,
 * an ad-hoc signature on arm64, the same __TEXT size, and a file size within
 * 128 bytes. */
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
const target = `darwin-${process.arch === "arm64" ? "arm64" : "x64"}`;
const helperPackage = (() => {
  try {
    return require.resolve(`@scriptc/llvm-${target}/package.json`);
  } catch {
    return null;
  }
})();
const helper =
  helperPackage === null ? null : join(dirname(helperPackage), "bin", "scriptc-llvm-codegen");
const packRoot = join(repoRoot, "packages", `runtime-${target}`);
const sysroot = join(packRoot, "artifacts", "sysroot");
const supported =
  process.platform === "darwin" &&
  helper !== null &&
  existsSync(helper) &&
  existsSync(join(sysroot, "libSystem.tbd"));
const HELLO = `console.log("hello", "world");\n`;

async function build(name: string, bundled: "0" | "1"): Promise<string> {
  const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/bundled-macos", name);
  const sourcePath = join(outDir, "main.ts");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(sourcePath, HELLO);
  const saved = { ...process.env };
  process.env["SCRIPTC_BUNDLED_LINKER"] = bundled;
  // The baseline is the machine's own driver (clang -> Apple ld64), not an
  // lld that happens to be on PATH: an explicit driver skips -fuse-ld=lld.
  if (bundled === "0") process.env["SCRIPTC_LINKER"] = "/usr/bin/clang";
  else delete process.env["SCRIPTC_LINKER"];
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

/** The file size of one segment in `otool -l` output. */
function segmentFileSize(headers: string, segment: string): number {
  const block = headers
    .split(/\n(?=Load command)/)
    .find((part) => part.includes(`segname ${segment}`));
  const size = block === undefined ? null : /filesize (\d+|0x[0-9a-f]+)/.exec(block);
  if (size === null) throw new Error(`no filesize for segment ${segment}`);
  return size[1]!.startsWith("0x") ? Number.parseInt(size[1]!, 16) : Number(size[1]);
}

/** The size of one section in `otool -l` output. */
function sectionSize(headers: string, section: string): number {
  const block = headers.split(/\nSection\n/).find((part) => part.includes(`sectname ${section}`));
  const size = block === undefined ? null : /\n\s*size (0x[0-9a-f]+)/.exec(block);
  if (size === null) throw new Error(`no size for section ${section}`);
  return Number.parseInt(size[1]!, 16);
}

test.runIf(supported)(
  "a bundled macOS link matches the clang+ld64 link's Mach-O structure",
  async () => {
    const driver = await build("driver", "0");
    const bundled = await build("bundled", "1");
    const structures: { text: number; unwind: number }[] = [];
    for (const binary of [driver, bundled]) {
      const headers = (await execFileAsync("otool", ["-l", binary], { encoding: "utf8" })).stdout;
      structures.push({
        text: segmentFileSize(headers, "__TEXT"),
        unwind: sectionSize(headers, "__unwind_info"),
      });
      const libraries = (await execFileAsync("otool", ["-L", binary], { encoding: "utf8" })).stdout;
      expect(headers).toMatch(/LC_BUILD_VERSION/);
      expect(headers).toMatch(/minos 14\.0/);
      expect(headers).toMatch(/LC_MAIN/);
      expect(libraries).toMatch(/\/usr\/lib\/libSystem\.B\.dylib/);
      expect(libraries.split("\n").filter((line) => line.includes("/usr/lib/"))).toHaveLength(1);
      if (process.arch === "arm64") {
        const signature = (await execFileAsync("codesign", ["-dvv", binary], {
          encoding: "utf8",
        }).catch((error: { stderr?: string }) => ({ stdout: "", stderr: error.stderr ?? "" }))) as {
          stdout: string;
          stderr: string;
        };
        expect(`${signature.stdout}${signature.stderr}`).toMatch(/Signature=adhoc/);
      }
      expect((await execFileAsync(binary)).stdout).toBe("hello world\n");
    }
    const sizes = await Promise.all(
      [driver, bundled].map(async (binary) =>
        Number((await execFileAsync("stat", ["-f", "%z", binary])).stdout),
      ),
    );
    const [driverSize, bundledSize] = sizes as [number, number];
    const [driverStructure, bundledStructure] = structures as [
      { text: number; unwind: number },
      { text: number; unwind: number },
    ];
    // Compact unwind pages must stay packed: reserving 4 KiB for each page
    // pushes __TEXT past 64 KiB and grows the file by a whole page.
    expect(bundledStructure.unwind).toBeLessThanOrEqual(driverStructure.unwind + 64);
    expect(bundledStructure.text).toBe(driverStructure.text);
    // Byte parity: the two links may differ only by linker-internal tables.
    expect(Math.abs(bundledSize - driverSize)).toBeLessThanOrEqual(128);
  },
  120_000,
);
