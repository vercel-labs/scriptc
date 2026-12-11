import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";

const repository = join(import.meta.dirname, "../..");
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const name = "@scriptc/cli-linux-x64-gnu";
const executables = {
  "scriptc-linux-x64-gnu": "dist/bin/scriptc",
  "scriptc-tsc-linux-x64-gnu": "dist/lib/typescript/lib/tsc",
  "scriptc-tsc-ts-linux-x64-gnu": "dist/lib/tsc-ts/lib/tsc-ts",
};

/** A packed platform package: `mode` is what the packing step left on the
 * three files the compiler spawns, and `bin` whether package.json declares
 * them (the declaration is what makes npm and pnpm pack them executable). */
function tarball(options: { bin: boolean; mode: number }): string {
  const root = mkdtempSync("/tmp/scriptc-cli-package-mode-");
  directories.push(root);
  const pkg = join(root, "package");
  const write = (path: string, data: string) => {
    mkdirSync(join(pkg, path, ".."), { recursive: true });
    writeFileSync(join(pkg, path), data);
  };
  write(
    "package.json",
    JSON.stringify({
      name,
      version: "1.2.3",
      files: ["dist"],
      ...(options.bin ? { bin: executables } : {}),
    }),
  );
  for (const path of Object.values(executables)) {
    write(path, "fixture");
    chmodSync(join(pkg, path), options.mode);
  }
  write(
    "dist/bin/scriptc.json",
    JSON.stringify({
      schema: "scriptc.native-toolchain.v1",
      compiler_version: "1.2.3",
      target: "linux-x64-gnu",
      ts7: "../lib/typescript/lib/tsc",
      tsc_ts: "../lib/tsc-ts/lib/tsc-ts",
    }),
  );
  const archive = join(root, "package.tgz");
  const tar = spawnSync("tar", ["-czf", archive, "-C", root, "package"], { encoding: "utf8" });
  expect(tar.status, tar.stderr).toBe(0);
  return archive;
}

function verify(archive: string) {
  return spawnSync(
    process.execPath,
    [join(repository, "scripts/verify-native-cli-package-mode.mjs"), archive, name],
    { encoding: "utf8", timeout: 30_000 },
  );
}

test.skipIf(process.platform === "win32")(
  "a packed platform package carries 0755 and bin declarations",
  () => {
    const result = verify(tarball({ bin: true, mode: 0o755 }));
    expect(result.status, result.stderr).toBe(0);
  },
);

test.skipIf(process.platform === "win32")(
  "a packed platform package fails without bin declarations",
  () => {
    const result = verify(tarball({ bin: false, mode: 0o755 }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("must declare dist/bin/scriptc as an npm bin");
  },
);

test.skipIf(process.platform === "win32")(
  "a packed platform package fails when a bin entry lost its mode",
  () => {
    const result = verify(tarball({ bin: true, mode: 0o644 }));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("has mode 644");
    expect(result.stderr).toContain("expected 755");
  },
);
