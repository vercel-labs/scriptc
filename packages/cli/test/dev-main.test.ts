import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import {
  compareLanes,
  describeDifferences,
  normalizeNodeTestOutput,
  uncaughtHeadline,
} from "../dev/compare.mjs";
import { registerUrl, splitPassthrough } from "../dev/main.mjs";
import { devCacheRoot, nodeCacheRoot } from "../dev/paths.mjs";
import { discoverEntry, projectRootOf, watchedFile } from "../dev/project.mjs";
import { matchPathMapping, resolvePackageExports } from "../dev/resolve.mjs";
import { loadProjectResolution, parseJsonc } from "../dev/tsconfig.mjs";

const temporary: string[] = [];

function project(files: Record<string, string>): string {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-dev-unit-"));
  temporary.push(directory);
  for (const [name, content] of Object.entries(files)) {
    const path = join(directory, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  return directory;
}

afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("cache locations", () => {
  test("follow XDG_CACHE_HOME and the build cache", () => {
    expect(nodeCacheRoot({ XDG_CACHE_HOME: "/cache" })).toBe(join("/cache", "scriptc", "node"));
    expect(nodeCacheRoot({ XDG_CACHE_HOME: "/cache", SCRIPTC_CACHE_DIR: "/build" })).toBe(
      join("/build", "node"),
    );
    expect(devCacheRoot({ XDG_CACHE_HOME: "/cache" })).toBe(join("/cache", "scriptc", "dev"));
    expect(nodeCacheRoot({ SCRIPTC_NODE_CACHE_DIR: "/nodes" })).toBe("/nodes");
    expect(devCacheRoot({ SCRIPTC_DEV_CACHE_DIR: "/dev" })).toBe("/dev");
  });
});

describe("arguments", () => {
  test("-- splits the program's arguments from scriptc's", () => {
    expect(splitPassthrough(["app.ts", "--", "--port", "3000"])).toEqual({
      own: ["app.ts"],
      passthrough: ["--port", "3000"],
    });
    expect(splitPassthrough(["app.ts"])).toEqual({ own: ["app.ts"], passthrough: [] });
  });
});

describe("the loader import", () => {
  test("is a file URL, so a Windows drive path is not read as a scheme", () => {
    const path = join(dirname(new URL(import.meta.url).pathname), "a b", "register.mjs");
    expect(registerUrl(path)).toBe(pathToFileURL(path).href);
    expect(registerUrl(path).startsWith("file:")).toBe(true);
  });
});

describe("entry discovery", () => {
  test("prefers scriptc.entry, then a single bin, then main, then a conventional file", () => {
    const first = project({
      "package.json": JSON.stringify({
        scriptc: { entry: "./src/server.ts" },
        bin: "./src/cli.ts",
        main: "./src/main.ts",
      }),
      "src/server.ts": "",
      "src/cli.ts": "",
      "src/main.ts": "",
    });
    expect(discoverEntry(first)).toEqual({
      path: join(first, "src/server.ts"),
      source: "scriptc.entry",
    });

    const second = project({
      "package.json": JSON.stringify({ bin: { tool: "./tool.ts" }, main: "./main.ts" }),
      "tool.ts": "",
      "main.ts": "",
    });
    expect(discoverEntry(second).path).toBe(join(second, "tool.ts"));

    const third = project({ "package.json": "{}", "src/index.ts": "" });
    expect(discoverEntry(third).path).toBe(join(third, "src/index.ts"));
  });

  test("names an ambiguous bin instead of guessing", () => {
    const directory = project({
      "package.json": JSON.stringify({ bin: { a: "./a.ts", b: "./b.ts" } }),
      "a.ts": "",
      "b.ts": "",
    });
    expect(() => discoverEntry(directory)).toThrow(/ambiguous/);
  });

  test("reports the names it tried when no entry exists", () => {
    const directory = project({ "package.json": "{}" });
    expect(() => discoverEntry(directory)).toThrow(/run scriptc dev <file\.ts>/);
  });
});

describe("the project root and the watcher", () => {
  test("walks up to the nearest package.json", () => {
    const directory = project({ "package.json": "{}", "src/nested/file.ts": "" });
    expect(projectRootOf(join(directory, "src/nested/file.ts"))).toBe(directory);
  });

  test("watches project sources and ignores dependencies and generated output", () => {
    const root = "/work";
    expect(watchedFile(root, "/work/src/app.ts")).toBe(true);
    expect(watchedFile(root, "/work/node_modules/pkg/index.ts")).toBe(false);
    expect(watchedFile(root, "/work/.scriptc/app.ll")).toBe(false);
    expect(watchedFile(root, "/work/README.md")).toBe(false);
  });
});

describe("tsconfig resolution", () => {
  test("parses JSONC comments and trailing commas", () => {
    expect(
      JSON.parse(parseJsonc('{\n // a comment\n "a": [1, 2,], /* b */ "b": "x//y",\n}')),
    ).toEqual({
      a: [1, 2],
      b: "x//y",
    });
  });

  test("applies extends, baseUrl and paths", () => {
    const directory = project({
      "tsconfig.base.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@base/*": ["base/*"] } },
      }),
      "tsconfig.json": JSON.stringify({
        extends: "./tsconfig.base.json",
        compilerOptions: { paths: { "@app/*": ["src/*"] } },
      }),
      "src/x.ts": "",
    });
    const resolution = loadProjectResolution(directory);
    expect(resolution.baseDirectory).toBe(directory);
    expect(resolution.paths).toEqual({ "@app/*": [join(directory, "src", "*")] });
  });

  test("resolves a package's scriptc branch ahead of node, including patterns", () => {
    const directory = project({
      "s.ts": "",
      "n.js": "",
      "src/deep.ts": "",
      "lib/deep.js": "",
    });
    const manifest = {
      exports: {
        ".": { node: "./n.js", scriptc: "./s.ts", default: "./n.js" },
        "./*": { scriptc: "./src/*.ts", default: "./lib/*.js" },
      },
    };
    expect(resolvePackageExports(manifest, ".", ["node", "import", "scriptc"], directory)).toBe(
      join(directory, "s.ts"),
    );
    expect(
      resolvePackageExports(manifest, "./deep", ["node", "import", "scriptc"], directory),
    ).toBe(join(directory, "src/deep.ts"));
    expect(resolvePackageExports(manifest, "./deep", ["node", "import"], directory)).toBe(
      join(directory, "lib/deep.js"),
    );
    expect(
      resolvePackageExports(manifest, "./missing", ["node", "import", "scriptc"], directory),
    ).toBeNull();
  });

  test("resolves an inherited relative baseUrl against the config that declares it", () => {
    const directory = project({
      "config/base.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["lib/*"] } },
      }),
      "config/lib/x.ts": "",
      "tsconfig.json": JSON.stringify({ extends: "./config/base.json" }),
      "src/app.ts": "",
    });
    const resolution = loadProjectResolution(join(directory, "src"));
    expect(resolution.paths?.["@lib/*"]).toEqual([join(directory, "config", "lib", "*")]);
    expect(resolution.baseDirectory).toBe(join(directory, "config"));
  });

  test("resolves inherited paths against a baseUrl the child overrides", () => {
    const directory = project({
      "config/base.json": JSON.stringify({
        compilerOptions: { baseUrl: ".", paths: { "@lib/*": ["lib/*"] } },
      }),
      "config/lib/x.ts": "",
      "childbase/lib/x.ts": "",
      "tsconfig.json": JSON.stringify({
        extends: "./config/base.json",
        compilerOptions: { baseUrl: "./childbase" },
      }),
      "src/app.ts": "",
    });
    const resolution = loadProjectResolution(join(directory, "src"));
    expect(resolution.paths?.["@lib/*"]).toEqual([join(directory, "childbase", "lib", "*")]);
  });

  test("resolves paths with no baseUrl against the config that declares them", () => {
    const directory = project({
      "config/base.json": JSON.stringify({
        compilerOptions: { paths: { "@lib/*": ["lib/*"] } },
      }),
      "config/lib/x.ts": "",
      "tsconfig.json": JSON.stringify({ extends: "./config/base.json" }),
      "src/app.ts": "",
    });
    const resolution = loadProjectResolution(join(directory, "src"));
    expect(resolution.paths?.["@lib/*"]).toEqual([join(directory, "config", "lib", "*")]);
  });

  test("resolves child paths against an inherited baseUrl", () => {
    const directory = project({
      "config/base.json": JSON.stringify({ compilerOptions: { baseUrl: "./base" } }),
      "config/base/lib/x.ts": "",
      "lib/x.ts": "",
      "tsconfig.json": JSON.stringify({
        extends: "./config/base.json",
        compilerOptions: { paths: { "@x/*": ["lib/*"] } },
      }),
      "src/app.ts": "",
    });
    const resolution = loadProjectResolution(join(directory, "src"));
    expect(resolution.paths?.["@x/*"]).toEqual([join(directory, "config", "base", "lib", "*")]);
  });

  test("merges an extends array whose entries share a base config", () => {
    const directory = project({
      "config/base.json": JSON.stringify({ compilerOptions: { baseUrl: "." } }),
      "config/a.json": JSON.stringify({
        extends: "./base.json",
        compilerOptions: { paths: { "@a/*": ["a/*"] } },
      }),
      "config/b.json": JSON.stringify({
        extends: "./base.json",
        compilerOptions: { strict: true },
      }),
      "tsconfig.json": JSON.stringify({ extends: ["./config/a.json", "./config/b.json"] }),
      "src/app.ts": "",
    });
    const resolution = loadProjectResolution(join(directory, "src"));
    expect(resolution.baseDirectory).toBe(join(directory, "config"));
    expect(resolution.paths?.["@a/*"]).toEqual([join(directory, "config", "a", "*")]);
  });

  test("reports an extends cycle", () => {
    const directory = project({
      "a.json": JSON.stringify({ extends: "./b.json" }),
      "b.json": JSON.stringify({ extends: "./a.json" }),
      "tsconfig.json": JSON.stringify({ extends: "./a.json" }),
      "src/app.ts": "",
    });
    expect(() => loadProjectResolution(join(directory, "src"))).toThrow(/tsconfig extends cycle/);
  });

  test("matches exact keys before the longest wildcard key", () => {
    const paths = { "@x/*": ["one/*"], "@x/deep/*": ["two/*"], "@exact": ["three.ts"] };
    expect(matchPathMapping(paths, "@exact")).toEqual({ targets: ["three.ts"], match: null });
    expect(matchPathMapping(paths, "@x/deep/a.ts")).toEqual({
      targets: ["two/*"],
      match: "a.ts",
    });
    expect(matchPathMapping(paths, "@x/other")).toEqual({ targets: ["one/*"], match: "other" });
    expect(matchPathMapping(paths, "unrelated")).toBeNull();
  });
});

describe("comparison", () => {
  const lane = (exitCode: number, stdout = "", stderr = "") => ({ exitCode, stdout, stderr });

  test("agreeing runs have no differences", () => {
    expect(compareLanes(lane(0, "hi\n"), lane(0, "hi\n"))).toBeNull();
  });

  test("compares stdout and exit code", () => {
    expect(compareLanes(lane(0, "hi\n"), lane(0, "bye\n"))?.[0]?.stream).toBe("stdout");
    expect(compareLanes(lane(0), lane(1))?.[0]?.stream).toBe("exit code");
  });

  test("compares stderr on a successful run", () => {
    const differences = compareLanes(lane(0, "", "warn\n"), lane(0, "", "other\n"));
    expect(differences?.[0]?.stream).toBe("stderr");
  });

  test("compares the uncaught headline, not stacks, when a run fails", () => {
    const node = lane(1, "", "file:///app.ts:2\nTypeError: boom\n    at file:///app.ts:2:3\n");
    const native = lane(1, "", "Uncaught TypeError: boom\n    at app.ts:2:3\n");
    expect(compareLanes(node, native)).toBeNull();

    const other = lane(1, "", "Uncaught TypeError: bang\n");
    const differences = compareLanes(node, other);
    expect(differences?.[0]?.stream).toBe("stderr");
    expect(differences?.[0]?.native).toBe("TypeError: bang");
  });

  test("ignores a missing headline rather than diffing unrelated reports", () => {
    expect(compareLanes(lane(1, "", "no error here\n"), lane(1, "", "also nothing\n"))).toBeNull();
  });

  test("compares a program's own output as written when asked", () => {
    const node = lane(0, "    at not a stack frame\n");
    const other = lane(0, "    at another line\n");
    expect(compareLanes(node, other)).toBeNull();
    expect(compareLanes(node, other, { normalize: false })?.[0]?.stream).toBe("stdout");
  });

  test("normalizes durations and stack frames", () => {
    const input = "✔ works (12.5ms)\n    at file:///a.ts:1:1\nℹ duration_ms 42\n";
    expect(normalizeNodeTestOutput(input)).toContain("✔ works (Xms)");
    expect(normalizeNodeTestOutput(input)).toContain("ℹ duration_ms X");
    expect(normalizeNodeTestOutput(input)).not.toContain("at file");
  });

  test("extracts an uncaught headline from either report", () => {
    expect(uncaughtHeadline("Uncaught RangeError: x\n")).toBe("RangeError: x");
    expect(uncaughtHeadline("Error: boom\n")).toBe("Error: boom");
    expect(uncaughtHeadline("Uncaught Exception: boom\n")).toBe("Exception: boom");
    expect(uncaughtHeadline("app.ts:1\nAssertionError [ERR_ASSERTION]: nope\n")).toBe(
      "AssertionError: nope",
    );
  });

  test("reports different plain Error messages", () => {
    const node = lane(1, "", "Error: node message\n");
    const native = lane(1, "", "Uncaught Error: native message\n");
    const differences = compareLanes(node, native);
    expect(differences?.[0]?.stream).toBe("stderr");
    expect(differences?.[0]?.node).toBe("Error: node message");
    expect(differences?.[0]?.native).toBe("Error: native message");
  });

  test("describes the first difference", () => {
    const message = describeDifferences("app.ts", [
      { stream: "stdout", node: "a\n", native: "b\n" },
    ]);
    expect(message).toContain("native stdout differs at line 1");
    expect(message).toContain("- a");
    expect(message).toContain("+ b");
  });
});
