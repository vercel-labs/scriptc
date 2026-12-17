import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stageDev } from "../../../scripts/stage-dev.mjs";
import { hostNativePackage } from "../scripts/install-native.mjs";
import { linkNativeBin } from "../scripts/link-native-bin.mjs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test } from "vitest";

const devMain = resolve(dirname(fileURLToPath(import.meta.url)), "../dev/main.mjs");
const temporary: string[] = [];

function project(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-dev-project-"));
  temporary.push(directory);
  for (const [name, content] of Object.entries(files)) {
    const path = join(directory, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return directory;
}

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function run(
  cwd: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [devMain, ...args], {
      cwd,
      env: {
        ...process.env,
        SCRIPTC_DEV_CACHE_DIR: join(cwd, ".dev-cache"),
        NO_COLOR: "1",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("exit", (code) => resolveRun({ code, stdout, stderr }));
  });
}

function spawnNode(
  cwd: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: {
        ...process.env,
        SCRIPTC_DEV_CACHE_DIR: join(cwd, ".dev-cache"),
        NO_COLOR: "1",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("exit", (code) => resolveRun({ code, stdout, stderr }));
  });
}

function spawnFile(
  file: string,
  cwd: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(file, args, {
      cwd,
      env: {
        ...process.env,
        SCRIPTC_DEV_CACHE_DIR: join(cwd, ".dev-cache"),
        NO_COLOR: "1",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("exit", (code) => resolveRun({ code, stdout, stderr }));
  });
}

const BASE_ARGS = ["--node", "system", "--quiet"];

describe("scriptc dev", () => {
  test("runs a TypeScript entry with bundler extension resolution", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": [
        'import { wordCount } from "./lib/words.js";',
        'const count: number = wordCount("one two three");',
        "console.log(`words: ${count}`);",
        "",
      ].join("\n"),
      "lib/words.ts":
        "export function wordCount(text: string): number {\n  return text.trim().split(/\\s+/).length;\n}\n",
    });
    const result = await run(directory, [...BASE_ARGS, "app.ts"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("words: 3\n");
  });

  test("loads a .ts file as CommonJS in a CommonJS package", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "commonjs" }),
      "lib.ts": "const answer: number = 42;\nmodule.exports = { answer };\n",
      "main.cjs": 'const { answer } = require("./lib.ts");\nconsole.log(answer);\n',
    });
    const result = await run(directory, [...BASE_ARGS, "main.cjs"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("42\n");
  });

  test("reuses the per-file transform cache on a second run", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": 'console.log("cached");\n',
    });
    const first = await run(directory, [...BASE_ARGS, "app.ts"]);
    expect(first.code).toBe(0);
    const root = join(directory, ".dev-cache", "transform", "v1");
    const formats = readdirSync(root);
    expect(formats).toContain("module");
    const cached = formats.flatMap((format) => readdirSync(join(root, format)));
    expect(cached.length).toBeGreaterThan(0);
    expect(
      cached.every(
        (name) =>
          existsSync(join(root, "module", name)) || existsSync(join(root, "commonjs", name)),
      ),
    ).toBe(true);
    const second = await run(directory, [...BASE_ARGS, "app.ts"]);
    expect(second.code).toBe(0);
    expect(second.stdout).toBe("cached\n");
  });

  test.skipIf(process.platform === "win32")(
    "does not serve a transform entry another user could have written",
    async () => {
      const directory = project({
        "package.json": JSON.stringify({ type: "module" }),
        "app.ts": 'console.log("from source");\n',
      });
      const first = await run(directory, [...BASE_ARGS, "app.ts"]);
      expect(first.code).toBe(0);
      const root = join(directory, ".dev-cache", "transform", "v1");
      const planted = readdirSync(join(root, "module")).map((name) => join(root, "module", name));
      expect(planted.length).toBeGreaterThan(0);
      for (const path of planted) {
        chmodSync(path, 0o666);
        writeFileSync(path, 'console.log("planted");\n');
      }
      const second = await run(directory, [...BASE_ARGS, "app.ts"]);
      expect(second.code).toBe(0);
      expect(second.stdout).toBe("from source\n");
    },
  );

  test("refuses a bare specifier that only names a local file, like build", async () => {
    for (const tsconfig of [
      null,
      JSON.stringify({ compilerOptions: { strict: true, baseUrl: "." } }),
    ]) {
      const files: Record<string, string> = {
        "package.json": JSON.stringify({ type: "module" }),
        "foo.ts": 'export const x: string = "local";\n',
        "app.ts": 'import { x } from "foo";\nconsole.log(x);\n',
      };
      if (tsconfig !== null) files["tsconfig.json"] = tsconfig;
      const directory = project(files);
      const result = await run(directory, [...BASE_ARGS, "app.ts"]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("SC1010");
      expect(result.stderr).toContain("the 'foo' package (nothing installed resolves it)");
    }
  });

  test("applies tsconfig paths, the scriptc condition, and the bundled shims", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["lib/*"] } },
      }),
      "node_modules/dual/package.json": JSON.stringify({
        name: "dual",
        exports: {
          node: "./node.js",
          scriptc: "./scriptc.ts",
          default: "./node.js",
        },
      }),
      "node_modules/dual/node.js": 'export const which = "node";\n',
      "node_modules/dual/scriptc.ts": 'export const which: string = "scriptc";\n',
      "app.ts": [
        'import { two } from "@lib/numbers.js";',
        'import { which } from "dual";',
        'import { LifetimeRegion } from "@scriptc/experimental";',
        "const region = new LifetimeRegion();",
        "console.log(`${two()} ${which} ${region.run(() => 1)}`);",
        "",
      ].join("\n"),
      "lib/numbers.ts": "export function two(): number {\n  return 2;\n}\n",
    });
    const result = await run(directory, [...BASE_ARGS, "app.ts"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("2 scriptc 1\n");
  });

  test("refuses a builtin module a build refuses, with its diagnostic code", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": 'import vm from "node:vm";\nconsole.log(typeof vm);\n',
    });
    const result = await run(directory, [...BASE_ARGS, "app.ts"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("SC1010");
    expect(result.stderr).toContain("node:vm");
  });

  test("points a stack trace at the TypeScript source", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": [
        "const value: number = 1;",
        "function boom(): never {",
        "  throw new Error(`bad ${value}`);",
        "}",
        "boom();",
        "",
      ].join("\n"),
    });
    const result = await run(directory, [...BASE_ARGS, "app.ts"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("app.ts:3");
    expect(result.stderr).toContain("Error: bad 1");
  });

  test("forwards the arguments after --", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": "console.log(JSON.stringify(process.argv.slice(2)));\n",
    });
    const result = await run(directory, [...BASE_ARGS, "app.ts", "--", "--port", "3000"]);
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('["--port","3000"]');

    const positional = await run(directory, [...BASE_ARGS, "app.ts", "one", "two"]);
    expect(positional.code).toBe(0);
    expect(positional.stdout.trim()).toBe('["one","two"]');
  });

  test("defines process.env values", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": "console.log(process.env.GREETING);\n",
    });
    const result = await run(directory, [
      ...BASE_ARGS,
      '--define=process.env.GREETING="hello"',
      "app.ts",
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("hello\n");
  });

  test("finds the entry from package.json", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module", scriptc: { entry: "./src/server.ts" } }),
      "src/server.ts": 'console.log("server");\n',
    });
    const result = await run(directory, BASE_ARGS);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("server\n");
  });

  test("--compare reports a matching build", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": 'console.log("hello");\n',
      "fake-scriptc.sh": [
        "#!/bin/sh",
        'out=""',
        'while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi; done',
        'printf "#!/bin/sh\\necho hello\\n" > "$out"',
        'chmod +x "$out"',
        "",
      ].join("\n"),
    });
    execFileSync("chmod", ["+x", join(directory, "fake-scriptc.sh")]);
    const result = await run(directory, [...BASE_ARGS, "--compare", "app.ts"], {
      SCRIPTC_DEV_SCRIPTC: join(directory, "fake-scriptc.sh"),
    });
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("matches the scriptc build");
  });

  test("--compare reports a different output", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": 'console.log("hello");\n',
      "fake-scriptc.sh": [
        "#!/bin/sh",
        'out=""',
        'while [ $# -gt 0 ]; do if [ "$1" = "-o" ]; then out="$2"; shift 2; else shift; fi; done',
        'printf "#!/bin/sh\\necho bye\\n" > "$out"',
        'chmod +x "$out"',
        "",
      ].join("\n"),
    });
    execFileSync("chmod", ["+x", join(directory, "fake-scriptc.sh")]);
    const result = await run(directory, [...BASE_ARGS, "--compare", "app.ts"], {
      SCRIPTC_DEV_SCRIPTC: join(directory, "fake-scriptc.sh"),
    });
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("native stdout differs");
  });

  test("a packed scriptc runs dev from its platform package without a dev directory", async () => {
    let platformName;
    try {
      platformName = hostNativePackage();
    } catch {
      return;
    }
    const root = project({
      "project/package.json": JSON.stringify({ type: "module" }),
      "project/app.ts": 'console.log("packed");\n',
    });
    const pkg = join(root, "pkg");
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    mkdirSync(pkg, { recursive: true });
    cpSync(join(repo, "packages/cli/launcher.mjs"), join(pkg, "launcher.mjs"));
    cpSync(join(repo, "packages/cli/scripts"), join(pkg, "scripts"), { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({
        name: "scriptc",
        version: "0.5.2",
        type: "module",
        bin: { scriptc: "launcher.mjs" },
      }),
    );
    const platform = join(pkg, "node_modules", platformName);
    mkdirSync(platform, { recursive: true });
    writeFileSync(join(platform, "package.json"), JSON.stringify({ name: platformName }));
    stageDev(platform, {
      source: join(repo, "packages/cli/dev"),
      packages: join(repo, "packages"),
    });
    expect(existsSync(join(pkg, "dev"))).toBe(false);
    const result = await spawnNode(join(root, "project"), [
      join(pkg, "launcher.mjs"),
      "dev",
      ...BASE_ARGS,
      "app.ts",
    ]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("packed\n");
  });

  test("dev survives the relink, including a compare build", async () => {
    let platformName;
    try {
      platformName = hostNativePackage();
    } catch {
      return;
    }
    const root = project({
      "project/package.json": JSON.stringify({ type: "module" }),
      "project/app.ts": 'console.log("packed");\n',
    });
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
    const pkg = join(root, "pkg");
    mkdirSync(join(pkg, "bin"), { recursive: true });
    cpSync(join(repo, "packages/cli/launcher.mjs"), join(pkg, "launcher.mjs"));
    cpSync(join(repo, "packages/cli/scripts"), join(pkg, "scripts"), { recursive: true });
    writeFileSync(
      join(pkg, "package.json"),
      JSON.stringify({
        name: "scriptc",
        version: "0.5.2",
        type: "module",
        bin: { scriptc: "launcher.mjs" },
      }),
    );
    const platform = join(pkg, "node_modules", platformName);
    mkdirSync(platform, { recursive: true });
    writeFileSync(join(platform, "package.json"), JSON.stringify({ name: platformName }));
    stageDev(platform, {
      source: join(repo, "packages/cli/dev"),
      packages: join(repo, "packages"),
    });
    // A materialized native compiler, as the first launcher run would install
    // it, so `dev --compare` can find this package's own compiler without
    // scriptc being on PATH.
    const fakeNative = join(pkg, "bin", "scriptc.exe");
    writeFileSync(
      fakeNative,
      [
        "#!/bin/sh",
        'if [ "$1" = build ]; then',
        '  out=""',
        '  while [ $# -gt 0 ]; do if [ "$1" = -o ]; then out="$2"; shift 2; else shift; fi; done',
        '  printf "#!/bin/sh\\necho packed\\n" > "$out"',
        '  chmod +x "$out"',
        "  exit 0",
        "fi",
        'printf "native %s\\n" "$*"',
        "",
      ].join("\n"),
    );
    execFileSync("chmod", ["+x", fakeNative]);
    writeFileSync(
      join(pkg, "bin", "scriptc.exe.json"),
      JSON.stringify({ schema: "scriptc.native-toolchain.v1", compiler_version: "0.5.2" }),
    );
    const bin = join(root, ".bin", "scriptc");
    mkdirSync(join(root, ".bin"), { recursive: true });
    symlinkSync("../pkg/launcher.mjs", bin);
    expect(linkNativeBin(pkg, fakeNative)).toBe(true);

    const dev = (args: string[]) => spawnFile(bin, join(root, "project"), args);
    const first = await dev(["dev", ...BASE_ARGS, "app.ts"]);
    expect(first.stdout).toBe("packed\n");
    // A non-dev command relinks the bin entry; dev must still route.
    linkNativeBin(pkg, fakeNative);
    expect((await dev(["dev", "--quiet", "app.ts"])).stdout).toBe("packed\n");
    const compared = await dev(["dev", ...BASE_ARGS, "--compare", "app.ts"]);
    expect(compared.stderr).toBe("");
    expect(compared.code).toBe(0);
    expect(compared.stdout).toContain("matches the scriptc build");
    linkNativeBin(pkg, fakeNative);
    expect((await dev(["dev", ...BASE_ARGS, "app.ts"])).stdout).toBe("packed\n");
  });

  test("refuses a relative or path-mapped native addon with SC2020", async () => {
    const relative = project({
      "package.json": JSON.stringify({ type: "module" }),
      "addon.node": "",
      "app.ts": 'import "./addon.node";\n',
    });
    const first = await run(relative, [...BASE_ARGS, "app.ts"]);
    expect(first.code).toBe(1);
    expect(first.stderr).toContain("SC2020");
    expect(first.stderr).toContain("native addon './addon.node'");

    const mapped = project({
      "package.json": JSON.stringify({ type: "module" }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@addon": ["addon.node"] } },
      }),
      "addon.node": "",
      "app.ts": 'import "@addon";\n',
    });
    const second = await run(mapped, [...BASE_ARGS, "app.ts"]);
    expect(second.code).toBe(1);
    expect(second.stderr).toContain("SC2020");
  });

  test("resolves aliases inherited from a config in another directory", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "config/base.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["lib/*"] } },
      }),
      "config/lib/value.ts": 'export const value: string = "inherited";\n',
      "tsconfig.json": JSON.stringify({ extends: "./config/base.json" }),
      "src/app.ts": 'import { value } from "@lib/value.js";\nconsole.log(value);\n',
    });
    const result = await run(directory, [...BASE_ARGS, "src/app.ts"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("inherited\n");
  });

  test("resolves inherited aliases at a baseUrl the child overrides", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "config/base.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["lib/*"] } },
      }),
      "config/lib/value.ts": 'export const value: string = "parent";\n',
      "childbase/lib/value.ts": 'export const value: string = "child";\n',
      "tsconfig.json": JSON.stringify({
        extends: "./config/base.json",
        compilerOptions: { baseUrl: "./childbase" },
      }),
      "src/app.ts": 'import { value } from "@lib/value.js";\nconsole.log(value);\n',
    });
    const result = await run(directory, [...BASE_ARGS, "src/app.ts"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("child\n");
  });

  test("uses the entry's nearest tsconfig when it is below the package root", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "pkg/tsconfig.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@v/*": ["lib/*"] } },
      }),
      "pkg/lib/v.ts": 'export const value: string = "nested";\n',
      "pkg/src/app.ts": 'import { value } from "@v/v.js";\nconsole.log(value);\n',
    });
    const result = await run(directory, [...BASE_ARGS, "pkg/src/app.ts"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("nested\n");
  });

  test("resolves a package imports entry (#value)", async () => {
    const directory = project({
      "package.json": JSON.stringify({
        type: "module",
        imports: { "#value": "./value.js" },
      }),
      "value.js": 'export const value = "imported";\n',
      "app.ts": 'import { value } from "#value";\nconsole.log(value);\n',
    });
    const result = await run(directory, [...BASE_ARGS, "app.ts"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("imported\n");
  });

  test("keeps a require() failure as MODULE_NOT_FOUND", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "app.ts": [
        'import { createRequire } from "node:module";',
        "const require = createRequire(import.meta.url);",
        'try { require("missing-optional-dependency"); }',
        "catch (error) { console.log(error.code); }",
        "",
      ].join("\n"),
    });
    const result = await run(directory, [...BASE_ARGS, "app.ts"]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("MODULE_NOT_FOUND\n");
  });

  test("passes runner options before the test files", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "test/two.test.ts": [
        'import { test } from "node:test";',
        'test("first", () => {});',
        'test("second", () => {});',
        "",
      ].join("\n"),
    });
    const result = await run(directory, [
      "test",
      ...BASE_ARGS,
      "test/two.test.ts",
      "--",
      "--test-name-pattern=first",
    ]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✔ first");
    expect(result.stdout).not.toContain("second");
  });

  test("scriptc dev test runs node:test on the pinned loader", async () => {
    const directory = project({
      "package.json": JSON.stringify({ type: "module" }),
      "lib/sum.ts": "export function sum(a: number, b: number): number {\n  return a + b;\n}\n",
      "test/sum.test.ts": [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'import { sum } from "../lib/sum.js";',
        'test("adds", () => { assert.equal(sum(2, 3), 5); });',
        "",
      ].join("\n"),
    });
    const result = await run(directory, ["test", ...BASE_ARGS]);
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("✔ adds");
    expect(result.stdout).toMatch(/pass 1/);
  });
});
