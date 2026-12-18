import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  hostNativePackage,
  installNativeCli,
  installedNativeCli,
  nativeCliPackage,
} from "../scripts/install-native.mjs";
import { linkNativeBin } from "../scripts/link-native-bin.mjs";
import { prepareNativeCommand } from "../scripts/prepare-native.mjs";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(packageName = "@scriptc/cli-darwin-arm64") {
  // installNativeCli resolves the installation directory, and on macOS /tmp
  // is a link to /private/tmp, so the fixture's paths start resolved.
  const root = realpathSync(
    mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "scriptc-install-")),
  );
  roots.push(root);
  const directory = join(root, "installation");
  const platform = join(directory, "node_modules", packageName);
  const bin = join(platform, "dist/bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ name: "scriptc", version: "1.2.3" }),
  );
  writeFileSync(
    join(platform, "package.json"),
    JSON.stringify({ name: packageName, version: "1.2.3" }),
  );
  const binary = join(bin, process.platform === "win32" ? "scriptc.exe" : "scriptc");
  writeFileSync(binary, "native compiler payload");
  const toolchain = {
    schema: "scriptc.native-toolchain.v1",
    compiler_version: "1.2.3",
    target: "macos-arm64",
    ts7: "../lib/typescript/lib/tsc",
    llvm_package: "../lib/llvm",
    runtime_pack: "../lib/runtime",
    runtime_packs: [{ target: "macos-arm64", path: "../lib/runtime" }],
    linker: "clang",
    linker_args: [],
    dsymutil: "dsymutil",
    wasi_node_runner: "../lib/wasi/cli/wasi-runner.js",
    lib_diagnostics: "../lib/lib-diagnostics.json",
  };
  writeFileSync(binary + ".json", JSON.stringify(toolchain));
  const helpers = [
    toolchain.ts7,
    join(toolchain.llvm_package, "bin/scriptc-llvm-codegen"),
    join(toolchain.llvm_package, "bin/scriptc-comptime"),
  ].map((path) => resolve(bin, path));
  for (const path of helpers) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "native helper payload", { mode: 0o644 });
  }
  return { root, directory, packageName, platform, binary, toolchain, helpers };
}

test("selects only supported native host packages, including Linux libc", () => {
  expect(nativeCliPackage("darwin", "arm64", null)).toBe("@scriptc/cli-darwin-arm64");
  expect(nativeCliPackage("win32", "x64", null)).toBe("@scriptc/cli-win32-x64-msvc");
  expect(nativeCliPackage("linux", "x64", "glibc")).toBe("@scriptc/cli-linux-x64-gnu");
  expect(nativeCliPackage("linux", "arm64", "musl")).toBe("@scriptc/cli-linux-arm64-musl");
  expect(() => nativeCliPackage("linux", "x64", null)).toThrow("identify");
  expect(() => nativeCliPackage("win32", "arm64", null)).toThrow("no native command");
});

test("installs a direct executable and relocatable references to platform assets", () => {
  const f = fixture();
  const command = installNativeCli(f.directory, f.packageName);
  expect(readFileSync(command, "utf8")).toBe("native compiler payload");
  if (process.platform !== "win32") expect(statSync(command).mode & 0o111).toBe(0o111);
  if (process.platform !== "win32") {
    for (const helper of f.helpers) expect(statSync(helper).mode & 0o111).toBe(0o111);
  }
  const moved = join(f.root, "relocated");
  renameSync(f.directory, moved);
  const installed = join(moved, "bin/scriptc.exe");
  const manifest = JSON.parse(readFileSync(installed + ".json", "utf8"));
  const platform = join(moved, "node_modules", f.packageName, "dist/lib");
  expect(resolve(dirname(installed), manifest.ts7)).toBe(join(platform, "typescript/lib/tsc"));
  expect(resolve(dirname(installed), manifest.wasi_node_runner)).toBe(
    join(platform, "wasi/cli/wasi-runner.js"),
  );
  expect(resolve(dirname(installed), manifest.lib_diagnostics)).toBe(
    join(platform, "lib-diagnostics.json"),
  );
  expect(resolve(dirname(installed), manifest.runtime_packs[0].path)).toBe(
    join(platform, "runtime"),
  );
  expect(manifest.linker).toBe("clang");
  expect(JSON.stringify(manifest)).not.toContain(f.directory);
});

test("reports an installed command only while it matches this package's version", () => {
  const f = fixture();
  expect(installedNativeCli(f.directory)).toBeNull();
  const command = installNativeCli(f.directory, f.packageName);
  expect(installedNativeCli(f.directory)).toBe(command);
  writeFileSync(
    join(f.directory, "package.json"),
    JSON.stringify({ name: "scriptc", version: "1.2.4" }),
  );
  expect(installedNativeCli(f.directory)).toBeNull();
});

test.skipIf(process.platform === "win32")("relinks a pnpm shim that runs the launcher", () => {
  const f = fixture();
  const command = installNativeCli(f.directory, f.packageName);
  const launcher = join(f.directory, "launcher.mjs");
  writeFileSync(launcher, "#!/usr/bin/env node\n");
  writeFileSync(
    join(f.directory, "package.json"),
    JSON.stringify({ name: "scriptc", version: "1.2.3", bin: { scriptc: "launcher.mjs" } }),
  );
  const bin = join(f.root, ".bin");
  mkdirSync(bin, { recursive: true });
  // pnpm writes the marker relative to the shim's own directory.
  writeFileSync(
    join(bin, "scriptc"),
    `#!/bin/sh\nexec node "$basedir"/'../installation/launcher.mjs' "$@"\n# cmd-shim-target=../installation/launcher.mjs\n`,
  );
  expect(linkNativeBin(f.directory, command)).toBe(true);
  const shim = readFileSync(join(bin, "scriptc"), "utf8");
  expect(shim).toContain("# cmd-shim-target=../installation/launcher.mjs");
  // The shim reaches both the compiler and the launcher relative to itself.
  expect(shim).toContain(`compiler="$basedir"/'../installation/bin/scriptc.exe'`);
  expect(shim).toContain(`node_exec='${process.execPath}'`);
  expect(shim).toContain(`exec "$node_exec" "$basedir"/'../installation/launcher.mjs' "$@"`);
  expect(shim).not.toContain(`dirname`);
  expect(shim).not.toContain(f.directory);
});

test.each(["hoisted", "pnpm"])(
  "resolves the LLVM helper and runtime pack a platform package depends on (%s)",
  (layout) => {
    const f = fixture();
    const helper = "@scriptc/llvm-darwin-arm64";
    const runtime = "@scriptc/runtime-darwin-arm64";
    const toolchain: Record<string, unknown> = { ...f.toolchain };
    delete toolchain.llvm_package;
    delete toolchain.runtime_pack;
    delete toolchain.runtime_packs;
    writeFileSync(f.binary + ".json", JSON.stringify(toolchain));
    // pnpm links a package's dependencies beside it in its virtual store,
    // where the installation's node_modules does not see them.
    const platform =
      layout === "pnpm"
        ? join(f.directory, "node_modules/.pnpm/cli@1.2.3/node_modules", f.packageName)
        : f.platform;
    if (layout === "pnpm") {
      mkdirSync(dirname(platform), { recursive: true });
      renameSync(f.platform, platform);
      symlinkSync(platform, f.platform, "junction");
    }
    const modules =
      layout === "pnpm" ? dirname(dirname(platform)) : join(f.directory, "node_modules");
    writeFileSync(
      join(platform, "package.json"),
      JSON.stringify({
        name: f.packageName,
        version: "1.2.3",
        dependencies: { [helper]: "1.2.3", [runtime]: "1.2.3" },
      }),
    );
    for (const name of [helper, runtime]) {
      mkdirSync(join(modules, name), { recursive: true });
      writeFileSync(
        join(modules, name, "package.json"),
        JSON.stringify({ name, version: "1.2.3" }),
      );
    }
    mkdirSync(join(modules, helper, "bin"));
    for (const tool of ["scriptc-llvm-codegen", "scriptc-comptime"])
      writeFileSync(join(modules, helper, "bin", tool), "helper", { mode: 0o644 });
    const command = installNativeCli(f.directory, f.packageName);
    const manifest = JSON.parse(readFileSync(command + ".json", "utf8"));
    const bin = dirname(command);
    expect(resolve(bin, manifest.llvm_package)).toBe(join(modules, helper));
    expect(resolve(bin, manifest.runtime_pack)).toBe(join(modules, runtime));
    expect(manifest.runtime_packs).toEqual([
      { target: "macos-arm64", path: manifest.runtime_pack },
    ]);
    if (process.platform !== "win32")
      for (const tool of ["scriptc-llvm-codegen", "scriptc-comptime"])
        expect(statSync(join(modules, helper, "bin", tool)).mode & 0o111).toBe(0o111);
    writeFileSync(
      join(modules, runtime, "package.json"),
      JSON.stringify({ name: runtime, version: "1.2.4" }),
    );
    expect(() => installNativeCli(f.directory, f.packageName)).toThrow(
      `scriptc requires ${runtime}@1.2.3, found 1.2.4`,
    );
    rmSync(join(modules, runtime), { recursive: true });
    expect(() => installNativeCli(f.directory, f.packageName)).toThrow(
      `scriptc requires ${runtime}@1.2.3; reinstall scriptc`,
    );
  },
);

test("missing and mismatched packages fail without replacing an installed command", () => {
  const f = fixture();
  const command = installNativeCli(f.directory, f.packageName);
  writeFileSync(
    join(f.platform, "package.json"),
    JSON.stringify({ name: f.packageName, version: "1.2.4" }),
  );
  expect(() => installNativeCli(f.directory, f.packageName)).toThrow("found 1.2.4");
  expect(() => installNativeCli(f.directory, "@scriptc/cli-missing")).toThrow(
    "optional dependencies",
  );
  expect(readFileSync(command, "utf8")).toBe("native compiler payload");
});

test("npm links the launcher's native executable on first use", () => {
  const f = fixture(hostNativePackage());
  // Keep the package payload small while exercising npm's native shim.
  // Production command coverage builds the real compiler in the bootstrap gate.
  const windows = process.platform === "win32";
  if (windows) copyFileSync(process.execPath, f.binary);
  else {
    const source = join(f.root, "payload.c");
    writeFileSync(
      source,
      '#include <stdio.h>\nint main(void) { puts("native compiler"); return 0; }\n',
    );
    execFileSync("clang", [source, "-o", f.binary]);
  }
  for (const helper of f.helpers) writeFileSync(helper, "#!/bin/sh\nprintf 'native helper\\n'\n");
  const packageName = "scriptc-native-install-test";
  const scripts = join(f.directory, "scripts");
  mkdirSync(scripts);
  for (const script of ["install-native.mjs", "link-native-bin.mjs"]) {
    copyFileSync(join(import.meta.dirname, "../scripts", script), join(scripts, script));
  }
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const npmEnv = {
    ...process.env,
    NODE_PATH: "",
    npm_config_cache: join(f.root, "npm-cache"),
    npm_config_update_notifier: "false",
  };
  const pack = (directory: string): string => {
    const result = execFileSync(npm, ["pack", "--json", "--ignore-scripts"], {
      cwd: directory,
      env: npmEnv,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    return join(directory, (JSON.parse(result) as { filename: string }[])[0]!.filename);
  };
  const platformTarball = pack(f.platform);
  writeFileSync(
    join(f.directory, "package.json"),
    JSON.stringify({
      name: packageName,
      version: "1.2.3",
      type: "module",
      bin: { [packageName]: "launcher.mjs" },
      files: ["bin", "launcher.mjs", "scripts"],
      optionalDependencies: { [f.packageName]: "file:" + platformTarball },
    }),
  );
  prepareNativeCommand(f.directory);
  const tarball = pack(f.directory);
  const install = (name: string, extra: string[]): string => {
    const directory = join(f.root, name);
    mkdirSync(directory);
    execFileSync(npm, ["install", "--offline", "--no-audit", "--no-fund", ...extra, tarball], {
      cwd: directory,
      env: npmEnv,
      shell: windows,
      stdio: "pipe",
    });
    const command = join(directory, "node_modules/.bin", packageName + (windows ? ".cmd" : ""));
    const result = execFileSync(command, windows ? ["--version"] : ["native compiler"], {
      env: { ...process.env, NODE_PATH: "" },
      encoding: "utf8",
      shell: windows,
    });
    expect(result.trim()).toBe(windows ? process.version : "native compiler");
    expect(existsSync(join(directory, "node_modules", packageName, "bin", "scriptc.exe"))).toBe(
      true,
    );
    return directory;
  };
  const installed = install("npm-install", []);
  if (!windows) {
    const bin = join(installed, "node_modules", packageName, "bin");
    const manifest = JSON.parse(readFileSync(join(bin, "scriptc.exe.json"), "utf8"));
    for (const helper of [
      manifest.ts7,
      join(manifest.llvm_package, "bin/scriptc-llvm-codegen"),
      join(manifest.llvm_package, "bin/scriptc-comptime"),
    ]) {
      expect(
        execFileSync(resolve(bin, helper), [], {
          env: { ...process.env, PATH: "" },
          encoding: "utf8",
        }).trim(),
      ).toBe("native helper");
    }
    // The first run pointed the bin entry at the compiler, skipping Node.
    expect(realpathSync(join(installed, "node_modules/.bin", packageName))).toBe(
      realpathSync(join(bin, "scriptc.exe")),
    );
  }
  // The package declares no install scripts (npm 12, pnpm and bun block
  // them by default); the launcher installs the compiler on first use.
  install("npm-ignore-scripts", ["--ignore-scripts"]);
}, 60_000);

test.skipIf(process.platform === "win32")(
  "the launcher forwards a termination signal and exits by it",
  async () => {
    const f = fixture(hostNativePackage());
    const pidFile = join(f.root, "compiler.pid");
    // A compiler that records its pid and keeps running, so a signal that
    // reaches only Node leaves an orphan.
    writeFileSync(f.binary, `#!/bin/sh\necho $$ > "${pidFile}"\nexec sleep 30\n`, {
      mode: 0o755,
    });
    const scripts = join(f.directory, "scripts");
    mkdirSync(scripts);
    for (const script of ["install-native.mjs", "link-native-bin.mjs"]) {
      copyFileSync(join(import.meta.dirname, "../scripts", script), join(scripts, script));
    }
    writeFileSync(
      join(f.directory, "package.json"),
      JSON.stringify({
        name: "scriptc-launcher-signal-test",
        version: "1.2.3",
        type: "module",
        bin: { scriptc: "launcher.mjs" },
        files: ["bin", "launcher.mjs", "scripts"],
      }),
    );
    prepareNativeCommand(f.directory);
    const launcher = spawn(process.execPath, [join(f.directory, "launcher.mjs")], {
      stdio: "ignore",
    });
    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      launcher.on("exit", (code, signal) => resolve({ code, signal })),
    );
    for (let i = 0; i < 250 && !existsSync(pidFile); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(existsSync(pidFile)).toBe(true);
    const compilerPid = Number(readFileSync(pidFile, "utf8").trim());
    launcher.kill("SIGTERM");
    expect((await exited).signal).toBe("SIGTERM");
    let running = true;
    for (let i = 0; i < 100 && running; i++) {
      try {
        process.kill(compilerPid, 0);
        await new Promise((resolve) => setTimeout(resolve, 20));
      } catch {
        running = false;
      }
    }
    expect(running).toBe(false);
  },
  20_000,
);

test.skipIf(process.platform === "win32")(
  "a relinked pnpm shim keeps working after the project moves",
  () => {
    const f = fixture(hostNativePackage());
    writeFileSync(f.binary, "#!/bin/sh\necho native compiler\n", { mode: 0o755 });
    const project = join(f.root, "project");
    const packageRoot = join(project, "node_modules", "scriptc");
    mkdirSync(join(project, "node_modules"), { recursive: true });
    cpSync(f.directory, packageRoot, { recursive: true });
    const scripts = join(packageRoot, "scripts");
    mkdirSync(scripts);
    for (const script of ["install-native.mjs", "link-native-bin.mjs"]) {
      copyFileSync(join(import.meta.dirname, "../scripts", script), join(scripts, script));
    }
    writeFileSync(
      join(packageRoot, "package.json"),
      JSON.stringify({
        name: "scriptc",
        version: "1.2.3",
        type: "module",
        bin: { scriptc: "launcher.mjs" },
        files: ["bin", "launcher.mjs", "scripts"],
      }),
    );
    prepareNativeCommand(packageRoot);
    const bin = join(project, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "scriptc"),
      "#!/bin/sh\n" +
        `basedir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\n` +
        `exec node "$basedir"/'../scriptc/launcher.mjs' "$@"\n` +
        "# cmd-shim-target=../scriptc/launcher.mjs\n",
      { mode: 0o755 },
    );
    const shim = join(bin, "scriptc");
    const run = (directory: string, env: NodeJS.ProcessEnv = process.env): string =>
      execFileSync(join(directory, "node_modules", ".bin", "scriptc"), ["native compiler"], {
        cwd: directory,
        env,
        encoding: "utf8",
      }).trim();
    expect(run(project)).toBe("native compiler");
    const rewritten = readFileSync(shim, "utf8");
    expect(rewritten).toContain(`compiler="$basedir"/'../scriptc/bin/scriptc.exe'`);
    expect(rewritten).not.toContain(project);
    // node_modules/.bin is first on PATH while the shim runs; a dependency
    // shipping its own dirname or node must never be executed.
    const hostile = join(f.root, "hostile-bin");
    mkdirSync(hostile);
    const dirnameRan = join(f.root, "dirname-ran");
    const nodeRan = join(f.root, "node-ran");
    writeFileSync(
      join(hostile, "dirname"),
      `#!/bin/sh\nprintf exploited > "${dirnameRan}"\nexit 1\n`,
      { mode: 0o755 },
    );
    writeFileSync(join(hostile, "node"), `#!/bin/sh\nprintf exploited > "${nodeRan}"\nexit 1\n`, {
      mode: 0o755,
    });
    const hostileEnv = {
      ...process.env,
      PATH: `${hostile}:${process.env.PATH ?? ""}`,
    };
    expect(run(project, hostileEnv)).toBe("native compiler");
    expect(existsSync(dirnameRan)).toBe(false);
    // Moving the installed project leaves the relative shim intact.
    const moved = join(f.root, "moved-project");
    renameSync(project, moved);
    expect(run(moved, hostileEnv)).toBe("native compiler");
    // A missing compiler falls back to the launcher, which sets it up again;
    // the fallback uses the node that installed it, not PATH's.
    rmSync(join(moved, "node_modules", "scriptc", "bin", "scriptc.exe"));
    expect(run(moved, hostileEnv)).toBe("native compiler");
    expect(existsSync(nodeRan)).toBe(false);
    expect(existsSync(dirnameRan)).toBe(false);
  },
  60_000,
);

test.skipIf(process.platform === "win32")(
  "a planted staging symlink cannot redirect the shim rewrite",
  () => {
    const f = fixture();
    const command = installNativeCli(f.directory, f.packageName);
    const launcher = join(f.directory, "launcher.mjs");
    writeFileSync(launcher, "#!/usr/bin/env node\n");
    writeFileSync(
      join(f.directory, "package.json"),
      JSON.stringify({ name: "scriptc", version: "1.2.3", bin: { scriptc: "launcher.mjs" } }),
    );
    const bin = join(f.root, ".bin");
    mkdirSync(bin, { recursive: true });
    // A forged marker in a regular pnpm-shaped shim.
    writeFileSync(
      join(bin, "scriptc"),
      `#!/bin/sh\nexec node "$basedir"/'../installation/launcher.mjs' "$@"\n` +
        "# cmd-shim-target=../installation/launcher.mjs\n",
    );
    const victim = join(f.root, "victim.txt");
    writeFileSync(victim, "do not touch\n");
    // The staging name the old implementation used, planted as a symlink to
    // a file the trusted run must never write.
    const planted = join(bin, `scriptc.link-${process.pid}`);
    symlinkSync(victim, planted);
    expect(linkNativeBin(f.directory, command)).toBe(true);
    expect(readFileSync(victim, "utf8")).toBe("do not touch\n");
    const shim = readFileSync(join(bin, "scriptc"), "utf8");
    expect(shim).toContain(`compiler="$basedir"/'../installation/bin/scriptc.exe'`);
    expect(lstatSync(planted).isSymbolicLink()).toBe(true);
  },
);

test.skipIf(process.platform === "win32")("a bin entry linked elsewhere is left alone", () => {
  const f = fixture();
  const command = installNativeCli(f.directory, f.packageName);
  writeFileSync(join(f.directory, "launcher.mjs"), "#!/usr/bin/env node\n");
  writeFileSync(
    join(f.directory, "package.json"),
    JSON.stringify({ name: "scriptc", version: "1.2.3", bin: { scriptc: "launcher.mjs" } }),
  );
  const bin = join(f.root, ".bin");
  mkdirSync(bin, { recursive: true });
  const victim = join(f.root, "victim.txt");
  writeFileSync(victim, "do not touch\n");
  symlinkSync(victim, join(bin, "scriptc"));
  expect(linkNativeBin(f.directory, command)).toBe(false);
  expect(readFileSync(victim, "utf8")).toBe("do not touch\n");
});

test("the published CLI runs the launcher, not an install script", () => {
  const manifest = JSON.parse(
    readFileSync(join(import.meta.dirname, "../package.json"), "utf8"),
  ) as {
    bin?: Record<string, string>;
    files?: string[];
    scripts?: Record<string, string>;
  };
  // npm 12, pnpm and bun block dependency install scripts: the command must
  // be the launcher, which sets up the native compiler on first use.
  expect(manifest.bin).toEqual({ scriptc: "launcher.mjs" });
  expect(manifest.files).toContain("launcher.mjs");
  expect(manifest.scripts?.postinstall).toBeUndefined();
});

test("a missing native package fails with the package to install", () => {
  const f = fixture();
  // Nothing resolves for this host: the optional platform package is absent
  // even though this fixture's own (darwin) platform package exists.
  rmSync(f.platform, { recursive: true, force: true });
  const packageName = "scriptc-native-install-missing";
  const scripts = join(f.directory, "scripts");
  mkdirSync(scripts);
  for (const script of ["install-native.mjs", "link-native-bin.mjs"]) {
    copyFileSync(join(import.meta.dirname, "../scripts", script), join(scripts, script));
  }
  writeFileSync(
    join(f.directory, "package.json"),
    JSON.stringify({
      name: packageName,
      version: "1.2.3",
      type: "module",
      bin: { [packageName]: "launcher.mjs" },
      files: ["launcher.mjs", "scripts"],
    }),
  );
  prepareNativeCommand(f.directory);
  const result = spawnSync(process.execPath, [join(f.directory, "launcher.mjs")], {
    env: { ...process.env, NODE_PATH: "" },
    encoding: "utf8",
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("optional dependencies enabled");
  expect(result.stderr).toContain("Fix: npm install -D @scriptc/cli-");
  expect(result.stderr).toContain("1.2.3");
});
