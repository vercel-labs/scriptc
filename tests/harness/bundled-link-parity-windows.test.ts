/* A bundled Windows link has to produce the executable a zig cc link
 * produces: PE32+ x64, the same subsystem, UCRT and Win32 imports only, and
 * a size within 2%. */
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
    return require.resolve("@scriptc/llvm-win32-x64-msvc/package.json");
  } catch {
    return null;
  }
})();
const helper =
  helperPackage === null ? null : join(dirname(helperPackage), "bin", "scriptc-llvm-codegen.exe");
const packRoot = join(repoRoot, "packages", "runtime-win32-x64-msvc");
const sysroot = join(packRoot, "artifacts", "sysroot");
const supported =
  process.platform === "win32" &&
  process.arch === "x64" &&
  helper !== null &&
  existsSync(helper) &&
  existsSync(join(sysroot, "crt2.obj"));
const HELLO = `console.log("hello", "world");\n`;

async function build(name: string, bundled: "0" | "1"): Promise<string> {
  const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/bundled-windows", name);
  const sourcePath = join(outDir, "main.ts");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(sourcePath, HELLO);
  const saved = { ...process.env };
  process.env["SCRIPTC_BUNDLED_LINKER"] = bundled;
  process.env["SCRIPTC_NO_CACHE"] = "1";
  delete process.env["SCRIPTC_TARGET"];
  try {
    const result = await compile(sourcePath, {
      outPath: join(outDir, "program.exe"),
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

test.runIf(supported)(
  "a bundled Windows link matches the zig cc link's PE structure",
  async () => {
    const driver = await build("driver", "0");
    const bundled = await build("bundled", "1");
    for (const binary of [driver, bundled]) {
      const headers = (
        await execFileAsync("llvm-readobj", ["--file-headers", "--coff-imports", binary], {
          encoding: "utf8",
        })
      ).stdout;
      expect(headers).toMatch(/Format: COFF-x86-64/);
      expect(headers).toMatch(/Subsystem: IMAGE_SUBSYSTEM_WINDOWS_CUI/);
      const imports = [...headers.matchAll(/Name: (\S+\.dll)/gi)].map((match) =>
        match[1]!.toLowerCase(),
      );
      for (const name of imports)
        expect(
          /^(?:api-ms-win-crt-|kernel32|ntdll|user32|shell32|advapi32|iphlpapi|ws2_32|bcrypt|crypt32)/.test(
            name,
          ),
          name,
        ).toBe(true);
      expect((await execFileAsync(binary)).stdout).toBe("hello world\r\n");
    }
    const sizes = await Promise.all(
      [driver, bundled].map(async (binary) =>
        Number((await execFileAsync("stat", ["-c", "%s", binary])).stdout),
      ),
    );
    const [driverSize, bundledSize] = sizes as [number, number];
    expect(Math.abs(bundledSize - driverSize) / driverSize).toBeLessThan(0.02);
  },
  120_000,
);
