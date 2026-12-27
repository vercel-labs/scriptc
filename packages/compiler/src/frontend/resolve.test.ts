import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  clearResolveCaches,
  isNodeModulesPath,
  isSourcePackagePath,
  nearestInvalidPackageJsonPath,
  projectDtsRuntimeSibling,
  resolveBareModule,
  resolveExports,
  rememberProjectTypes,
  rememberedProjectTypes,
  resolveInTypeRoots,
  resolveProjectModule,
  resolveTypesAsProject,
  resolveWorkspaceSourceModule,
  setProjectCustomConditions,
  setProjectPathMappings,
  setProjectRealm,
} from "./resolve.js";
import { setNpmStaticPackages } from "./npm-static.js";

const fixturesRoot = join(import.meta.dirname, "../../../..", "tests/fixtures");

test("resolver reset clears the active project package realm", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-resolve-reset-"));
  try {
    const src = join(dir, "src");
    const declaration = join(src, "value.d.ts");
    const runtime = join(src, "value.js");
    await mkdir(src);
    await Promise.all([
      writeFile(
        join(dir, "package.json"),
        '{"type":"module","imports":{"#value":{"source":"./src/value.js"}}}\n',
      ),
      writeFile(declaration, "export declare const value: number;\n"),
      writeFile(runtime, "export const value = 1;\n"),
    ]);

    clearResolveCaches();
    setProjectRealm(join(src, "main.ts"));
    expect(projectDtsRuntimeSibling(declaration)).toBe(runtime);
    setProjectCustomConditions(["source"]);
    setProjectPathMappings({ "@app/value": [join(src, "value")] });
    expect(resolveProjectModule(join(src, "main.ts"), "@app/value")).toBe(runtime);
    expect(resolveProjectModule(join(src, "main.ts"), "#value")).toBe(runtime);

    clearResolveCaches();
    expect(projectDtsRuntimeSibling(declaration)).toBeNull();
    expect(resolveProjectModule(join(src, "main.ts"), "@app/value")).toBeNull();
    expect(resolveProjectModule(join(src, "main.ts"), "#value")).toBeNull();
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a project without a package.json is one declaration realm", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-resolve-barerealm-"));
  try {
    const src = join(dir, "src");
    const nested = join(src, "nested");
    await mkdir(nested, { recursive: true });
    const declarations = {
      module: join(src, "value.d.ts"),
      esm: join(src, "value.d.mts"),
      cjs: join(src, "value.d.cts"),
      lone: join(src, "lone.d.ts"),
      other: join(nested, "other.d.ts"),
    };
    await Promise.all([
      writeFile(declarations.module, "export declare const value: number;\n"),
      writeFile(join(src, "value.js"), "export const value = 1;\n"),
      writeFile(declarations.esm, "export declare const value: number;\n"),
      writeFile(join(src, "value.mjs"), "export const value = 1;\n"),
      writeFile(declarations.cjs, "export declare const value: number;\n"),
      writeFile(join(src, "value.cjs"), "exports.value = 1;\n"),
      writeFile(declarations.lone, "export declare const value: number;\n"),
      writeFile(declarations.other, "export declare const value: number;\n"),
      writeFile(join(nested, "other.js"), "export const value = 1;\n"),
      writeFile(join(nested, "package.json"), '{"type":"module"}\n'),
    ]);

    clearResolveCaches();
    setProjectRealm(join(src, "main.ts"));
    expect(projectDtsRuntimeSibling(declarations.module)).toBe(join(src, "value.js"));
    expect(projectDtsRuntimeSibling(declarations.esm)).toBe(join(src, "value.mjs"));
    expect(projectDtsRuntimeSibling(declarations.cjs)).toBe(join(src, "value.cjs"));
    // A declaration without a runtime sibling, and one owned by a nested
    // package.json realm, stay declarations.
    expect(projectDtsRuntimeSibling(declarations.lone)).toBeNull();
    expect(projectDtsRuntimeSibling(declarations.other)).toBeNull();
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("source-only workspace packages are project modules while JavaScript packages stay external", () => {
  const sourceEntry = join(fixturesRoot, "workspace-source/main.ts");
  const sourceDir = realpathSync(join(fixturesRoot, "workspace-source/node_modules/wssource"));
  const sourceModule = join(sourceDir, "index.ts");
  const sourceMember = join(sourceDir, "describe.ts");
  const jsEntry = join(fixturesRoot, "npm/cases/workspace-linked/main.ts");

  clearResolveCaches();
  try {
    expect(resolveWorkspaceSourceModule(sourceEntry, "wssource")?.typesFile).toBe(sourceModule);
    expect(resolveProjectModule(sourceEntry, "wssource")).toBe(sourceModule);
    expect(resolveProjectModule(sourceModule, "./describe.js")).toBe(sourceMember);
    expect(resolveWorkspaceSourceModule(jsEntry, "wslinked")).toBeNull();
    expect(resolveProjectModule(jsEntry, "wslinked")).toBeNull();
  } finally {
    clearResolveCaches();
  }
});

test("a package that marks itself as source is program source wherever it is installed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-source-package-"));
  try {
    const write = async (path: string, text: string): Promise<void> => {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    };
    const marked = JSON.stringify({ name: "kit", scriptc: { source: true } });
    await write("node_modules/kit/package.json", marked);
    await write("node_modules/kit/src/index.ts", "export {};\n");
    await write("node_modules/@scope/kit/package.json", marked);
    await write("node_modules/@scope/kit/index.ts", "export {};\n");
    await write("node_modules/plain/package.json", JSON.stringify({ name: "plain" }));
    await write("node_modules/plain/index.ts", "export {};\n");
    await write(
      "node_modules/falsy/package.json",
      JSON.stringify({ name: "falsy", scriptc: { source: "true" } }),
    );
    await write("node_modules/falsy/index.ts", "export {};\n");
    // A dependency installed inside a source package answers for itself.
    await write("node_modules/kit/node_modules/dep/package.json", JSON.stringify({ name: "dep" }));
    await write("node_modules/kit/node_modules/dep/index.js", "export {};\n");

    clearResolveCaches();
    const at = (path: string): string => join(dir, path);
    for (const path of ["node_modules/kit/src/index.ts", "node_modules/@scope/kit/index.ts"]) {
      expect(isSourcePackagePath(at(path))).toBe(true);
      expect(isNodeModulesPath(at(path))).toBe(false);
    }
    for (const path of [
      "node_modules/plain/index.ts",
      "node_modules/falsy/index.ts",
      "node_modules/kit/node_modules/dep/index.js",
      "node_modules/@scope",
    ]) {
      expect(isSourcePackagePath(at(path))).toBe(false);
      expect(isNodeModulesPath(at(path))).toBe(true);
    }
    expect(isSourcePackagePath(at("main.ts"))).toBe(false);
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("package imports inside a --npm-static package answer the shipped JavaScript", async () => {
  // chalk 5's shape: a declaration twin beside every runtime file, and a
  // `{ node, default }` imports entry whose node target is what Node runs.
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "scriptc-resolve-imports-")));
  try {
    const pkg = join(dir, "node_modules", "colors");
    const vendor = join(pkg, "source", "vendor");
    await mkdir(join(vendor, "styles"), { recursive: true });
    await mkdir(join(vendor, "detect"), { recursive: true });
    await Promise.all([
      writeFile(
        join(pkg, "package.json"),
        JSON.stringify({
          name: "colors",
          version: "1.0.0",
          type: "module",
          exports: {
            ".": "./source/index.js",
            "./detect": {
              node: {
                import: "./source/vendor/detect/index.js",
                require: "./source/vendor/detect/require.cjs",
              },
            },
          },
          imports: {
            "#self": "colors/detect",
            "#styles": "./source/vendor/styles/index.js",
            "#detect": {
              node: "./source/vendor/detect/index.js",
              default: "./source/vendor/detect/browser.js",
            },
          },
        }),
      ),
      writeFile(join(pkg, "source", "index.js"), 'import styles from "#styles";\n'),
      writeFile(join(pkg, "source", "index.d.ts"), "export {};\n"),
      writeFile(join(vendor, "styles", "index.js"), "export default {};\n"),
      writeFile(join(vendor, "styles", "index.d.ts"), "export {};\n"),
      writeFile(join(vendor, "detect", "require.cjs"), "module.exports = 1;\n"),
      writeFile(join(vendor, "detect", "index.js"), "export default 1;\n"),
      writeFile(join(vendor, "detect", "index.d.ts"), "export {};\n"),
      writeFile(join(vendor, "detect", "browser.js"), "export default 0;\n"),
      writeFile(join(vendor, "detect", "browser.d.ts"), "export {};\n"),
    ]);
    const from = join(pkg, "source", "index.js");

    clearResolveCaches();
    setNpmStaticPackages([]);
    expect(resolveProjectModule(from, "#styles")).toBe(join(vendor, "styles", "index.d.ts"));

    clearResolveCaches();
    setNpmStaticPackages(["colors"]);
    expect(resolveProjectModule(from, "#styles")).toBe(join(vendor, "styles", "index.js"));
    expect(resolveProjectModule(from, "#detect")).toBe(join(vendor, "detect", "index.js"));
    for (const specifier of ["colors/detect", "#self"]) {
      expect(resolveProjectModule(from, specifier)).toBe(join(vendor, "detect", "index.js"));
      expect(resolveProjectModule(from, specifier, "require")).toBe(
        join(vendor, "detect", "require.cjs"),
      );
    }
    expect(resolveProjectModule(from, "#missing")).toBeNull();
  } finally {
    setNpmStaticPackages([]);
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

/** A project directory with the packages and typings the tests below name:
 * `files` maps a path under it to the file's text. */
async function projectTree(files: Record<string, string>): Promise<string> {
  const dir = realpathSync(await mkdtemp(join(tmpdir(), "scriptc-resolve-project-types-")));
  for (const [name, text] of Object.entries(files)) {
    const path = join(dir, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
  }
  return dir;
}

const MAPS_ONLY_BLENDS = JSON.stringify({
  name: "spice-rack",
  version: "0.8.3",
  type: "module",
  exports: { "./blends": { types: "./lib/blends.d.mts", default: "./lib/blends.mjs" } },
});

test("a node10 project reads a file the exports map does not list, for types only", async () => {
  const dir = await projectTree({
    "node_modules/spice-rack/package.json": MAPS_ONLY_BLENDS,
    "node_modules/spice-rack/lib/blends.d.mts": "export declare const titles: string[];\n",
    "node_modules/spice-rack/lib/blends.mjs": "export const titles = [];\n",
    "shims/subpaths.d.ts": "",
  });
  try {
    clearResolveCaches();
    const shim = join(dir, "shims/subpaths.d.ts");
    const main = join(dir, "main.ts");
    const declaration = join(dir, "node_modules/spice-rack/lib/blends.d.mts");
    const node10 = { typeRoots: [], byPath: true };
    const bundler = { typeRoots: [], byPath: false };
    // In the project's declaration file, and in an import Node erases.
    expect(resolveTypesAsProject(shim, "spice-rack/lib/blends.mjs", node10, true)).toBe(
      declaration,
    );
    expect(resolveTypesAsProject(main, "spice-rack/lib/blends.mjs", node10, true)).toBe(
      declaration,
    );
    // An import Node resolves at run time, where the map refuses it, stays
    // unresolved: preflight reports Node's refusal.
    expect(resolveTypesAsProject(main, "spice-rack/lib/blends.mjs", node10, false)).toBeNull();
    // A project that resolves as a bundler does reads the map, as its tsc.
    expect(resolveTypesAsProject(shim, "spice-rack/lib/blends.mjs", bundler, true)).toBeNull();
    // What the map lists resolves without help, and nothing is added.
    expect(resolveTypesAsProject(main, "spice-rack/blends", node10, false)).toBeNull();
    // Relative, package-internal, URL-like and missing specifiers.
    expect(resolveTypesAsProject(main, "./lib/blends.mjs", node10, true)).toBeNull();
    expect(resolveTypesAsProject(main, "#blends", node10, true)).toBeNull();
    expect(resolveTypesAsProject(main, "node:fs", node10, true)).toBeNull();
    expect(resolveTypesAsProject(shim, "missing-larder/lib/shelves.mjs", node10, true)).toBeNull();
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a node10 project finds declarations by path where the exports map names none", async () => {
  const dir = await projectTree({
    "node_modules/bread-proof/package.json": JSON.stringify({
      name: "bread-proof",
      version: "0.3.1",
      type: "module",
      exports: { "./rise": "./esm/rise.mjs" },
    }),
    "node_modules/bread-proof/esm/rise.mjs": "export function rise() {}\n",
    "node_modules/bread-proof/rise.d.ts": "export declare function rise(): void;\n",
  });
  try {
    clearResolveCaches();
    const main = join(dir, "main.ts");
    // Node loads the file the map names, so the import is not a refusal;
    // its declarations are where a lookup by path finds them.
    expect(
      resolveTypesAsProject(main, "bread-proof/rise", { typeRoots: [], byPath: true }, false),
    ).toBe(join(dir, "node_modules/bread-proof/rise.d.ts"));
    expect(
      resolveTypesAsProject(main, "bread-proof/rise", { typeRoots: [], byPath: false }, false),
    ).toBeNull();
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the scriptc export condition is selected before node, require and default", async () => {
  const dir = await projectTree({
    "node_modules/platform-choice/package.json": JSON.stringify({
      name: "platform-choice",
      version: "1.0.0",
      type: "module",
      // scriptc last, after node and default: its branch still wins.
      exports: {
        ".": {
          types: "./index.d.ts",
          node: "./node.mjs",
          default: "./default.mjs",
          scriptc: "./scriptc.mjs",
        },
      },
    }),
    "node_modules/platform-choice/index.d.ts": "export declare const value: string;\n",
    "node_modules/platform-choice/node.mjs": "export const value = 'node';\n",
    "node_modules/platform-choice/default.mjs": "export const value = 'default';\n",
    "node_modules/platform-choice/scriptc.mjs": "export const value = 'scriptc';\n",
    "node_modules/platform-choice-require/package.json": JSON.stringify({
      name: "platform-choice-require",
      version: "1.0.0",
      exports: {
        ".": { require: "./require.cjs", scriptc: "./scriptc.cjs", default: "./default.cjs" },
      },
    }),
    "node_modules/platform-choice-require/require.cjs": 'exports.value = "require";\n',
    "node_modules/platform-choice-require/scriptc.cjs": 'exports.value = "scriptc";\n',
    "node_modules/platform-choice-require/default.cjs": 'exports.value = "default";\n',
  });
  try {
    clearResolveCaches();
    const main = join(dir, "main.ts");
    const runtime = (pkg: string) => realpathSync(join(dir, "node_modules", pkg));
    // The compiled program runs the adapter the package ships for scriptc,
    // whatever place the map gives that key.
    expect(resolveBareModule(main, "platform-choice", "js-only")?.typesFile).toBe(
      runtime("platform-choice/scriptc.mjs"),
    );
    // The types branch keeps its lead, so the adapter is checked against
    // the package's declarations.
    expect(resolveBareModule(main, "platform-choice", "types-only")?.typesFile).toBe(
      runtime("platform-choice/index.d.ts"),
    );
    // A require edge asks its own condition set, and scriptc still leads.
    expect(
      resolveBareModule(main, "platform-choice-require", "js-only", "require")?.typesFile,
    ).toBe(runtime("platform-choice-require/scriptc.cjs"));
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("the scriptc export condition leads in the typed world, for self-references and package imports", async () => {
  const dir = await projectTree({
    // scriptc listed after default in each map: its branch still wins.
    "package.json": JSON.stringify({
      name: "adapter-app",
      type: "module",
      exports: { ".": { default: "./src/index.ts", scriptc: "./src/adapter.ts" } },
      imports: { "#impl": { default: "./src/a.ts", scriptc: "./src/b.ts" } },
    }),
    "src/index.ts": 'export const value: string = "default";\n',
    "src/adapter.ts": 'export const value: string = "scriptc";\n',
    "src/a.ts": 'export const which: string = "a";\n',
    "src/b.ts": 'export const which: string = "b";\n',
    "main.ts": "",
    "node_modules/typed-choice/package.json": JSON.stringify({
      name: "typed-choice",
      version: "1.0.0",
      type: "module",
      exports: { ".": { default: "./index.js", scriptc: "./adapter.js" } },
    }),
    "node_modules/typed-choice/index.js": 'export const value = "default";\n',
    "node_modules/typed-choice/index.d.ts": "export declare const value: string;\n",
    "node_modules/typed-choice/adapter.js": 'export const value = "scriptc";\n',
    "node_modules/typed-choice/adapter.d.ts": "export declare const value: string;\n",
    "node_modules/typed-first/package.json": JSON.stringify({
      name: "typed-first",
      version: "1.0.0",
      type: "module",
      exports: { ".": { import: "./index.js", scriptc: "./adapter.js", types: "./types.d.ts" } },
    }),
    "node_modules/typed-first/types.d.ts": "export declare const value: string;\n",
    "node_modules/typed-first/index.d.ts": "export declare const value: string;\n",
    "node_modules/typed-first/adapter.d.ts": "export declare const value: string;\n",
  });
  try {
    clearResolveCaches();
    const main = join(dir, "main.ts");
    expect(resolveProjectModule(main, "adapter-app")).toBe(join(dir, "src/adapter.ts"));
    expect(resolveProjectModule(main, "#impl")).toBe(join(dir, "src/b.ts"));
    // A typed package's declarations are the scriptc branch's twins.
    expect(resolveBareModule(main, "typed-choice")?.typesFile).toBe(
      join(dir, "node_modules/typed-choice/adapter.d.ts"),
    );
    // A types entry leads the scriptc branch wherever the map lists it.
    expect(resolveBareModule(main, "typed-first")?.typesFile).toBe(
      join(dir, "node_modules/typed-first/types.d.ts"),
    );
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a manifest field of the wrong type is absent, as Node reads it", async () => {
  const dir = await projectTree({
    "node_modules/main-false/package.json": '{ "name": "main-false", "main": false }',
    "node_modules/main-false/index.js": "exports.ok = true;\n",
    "node_modules/main-false/index.d.ts": "export declare const ok: boolean;\n",
    "node_modules/array-manifest/package.json": "[]",
    "node_modules/array-manifest/index.js": "exports.ok = true;\n",
  });
  try {
    clearResolveCaches();
    const main = join(dir, "main.ts");
    // `main` is not a string, so the directory loads its index instead.
    expect(resolveBareModule(main, "main-false")?.typesFile).toBe(
      join(dir, "node_modules/main-false/index.d.ts"),
    );
    // A document that is JSON but not an object is an invalid package scope.
    expect(nearestInvalidPackageJsonPath(join(dir, "node_modules/main-false/index.js"))).toBeNull();
    expect(nearestInvalidPackageJsonPath(join(dir, "node_modules/array-manifest/index.js"))).toBe(
      join(dir, "node_modules/array-manifest/package.json"),
    );
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a module without declarations in node_modules is found under a type root", async () => {
  const dir = await projectTree({
    "node_modules/pantry-units/package.json":
      '{ "name": "pantry-units", "version": "2.7.0", "main": "index.js" }',
    "node_modules/pantry-units/index.js": "exports.scale = () => [];\n",
    "node_modules/typed-kit/package.json":
      '{ "name": "typed-kit", "version": "1.0.0", "main": "index.js", "types": "index.d.ts" }',
    "node_modules/typed-kit/index.js": "exports.one = 1;\n",
    "node_modules/typed-kit/index.d.ts": "export declare const one: number;\n",
    "typings/pantry-units/index.d.ts": 'declare module "pantry-units";\n',
    "typings/typed-kit/index.d.ts": 'declare module "typed-kit";\n',
    "typings/count-kit.d.ts": "export declare function count(): number;\n",
    "typings/field-kit/package.json": '{ "types": "lib/main.d.ts" }',
    "typings/field-kit/lib/main.d.ts": "export {};\n",
    "typings/field-kit/index.d.ts": "export {};\n",
    "typings/empty-kit/readme.txt": "",
  });
  try {
    clearResolveCaches();
    const main = join(dir, "main.ts");
    const typeRoots = [join(dir, "missing-root"), join(dir, "typings")];
    const project = { typeRoots, byPath: false };
    // A file, a package directory's `types` file, a directory's index.
    expect(resolveInTypeRoots(typeRoots, "count-kit")).toBe(join(dir, "typings/count-kit.d.ts"));
    expect(resolveInTypeRoots(typeRoots, "field-kit")).toBe(
      join(dir, "typings/field-kit/lib/main.d.ts"),
    );
    expect(resolveInTypeRoots(typeRoots, "pantry-units")).toBe(
      join(dir, "typings/pantry-units/index.d.ts"),
    );
    expect(resolveInTypeRoots(typeRoots, "empty-kit")).toBeNull();
    expect(resolveInTypeRoots(typeRoots, "missing-larder")).toBeNull();
    expect(resolveInTypeRoots([], "count-kit")).toBeNull();
    // The package's JavaScript loads at run time; its declarations are the
    // type root's, before the JavaScript, as tsc orders them.
    expect(resolveTypesAsProject(main, "pantry-units", project, false)).toBe(
      join(dir, "typings/pantry-units/index.d.ts"),
    );
    // A package with declarations of its own keeps them.
    expect(resolveTypesAsProject(main, "typed-kit", project, false)).toBeNull();
    // A module nothing installed provides: only where Node never loads it.
    expect(resolveTypesAsProject(main, "count-kit", project, false)).toBeNull();
    expect(resolveTypesAsProject(main, "count-kit", project, true)).toBe(
      join(dir, "typings/count-kit.d.ts"),
    );
    expect(
      resolveTypesAsProject(main, "pantry-units", { typeRoots: [], byPath: false }, false),
    ).toBeNull();
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("an answer of an earlier load is asked again by the next, and dropped when it no longer holds", async () => {
  const dir = await projectTree({
    "node_modules/spice-rack/package.json": MAPS_ONLY_BLENDS,
    "node_modules/spice-rack/lib/blends.d.mts": "export declare const titles: string[];\n",
    "node_modules/spice-rack/lib/blends.mjs": "export const titles = [];\n",
    "shims/subpaths.d.ts": "",
  });
  try {
    clearResolveCaches();
    const config = join(dir, "tsconfig.json");
    const shim = join(dir, "shims/subpaths.d.ts");
    const declaration = join(dir, "node_modules/spice-rack/lib/blends.d.mts");
    const node10 = { typeRoots: [], byPath: true };
    expect(rememberedProjectTypes(config, node10).size).toBe(0);
    rememberProjectTypes(config, "spice-rack/lib/blends.mjs", shim, true);
    expect([...rememberedProjectTypes(config, node10)]).toEqual([
      ["spice-rack/lib/blends.mjs", declaration],
    ]);
    // Another tsconfig's loads, and settings under which the answer is gone.
    expect(rememberedProjectTypes(join(dir, "other/tsconfig.json"), node10).size).toBe(0);
    expect(rememberedProjectTypes(config, { typeRoots: [], byPath: false }).size).toBe(0);
    // The file is gone: the question is asked again, and has no answer.
    await rm(declaration);
    expect(rememberedProjectTypes(config, node10).size).toBe(0);
    // Nothing is remembered across compiles.
    await writeFile(declaration, "export declare const titles: string[];\n");
    expect(rememberedProjectTypes(config, node10).size).toBe(1);
    clearResolveCaches();
    expect(rememberedProjectTypes(config, node10).size).toBe(0);
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a project package-imports target with a declaration twin answers the runtime sibling", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-resolve-imports-runtime-"));
  try {
    const lib = join(dir, "lib");
    await mkdir(lib);
    await Promise.all([
      writeFile(
        join(dir, "package.json"),
        '{"type":"module","imports":{"#meta":"./lib/meta.mjs"}}\n',
      ),
      writeFile(join(lib, "meta.mjs"), 'export const version = "1.2.3";\n'),
      writeFile(join(lib, "meta.d.mts"), "export declare const version: string;\n"),
      writeFile(join(dir, "main.ts"), 'import { version } from "#meta";\nconsole.log(version);\n'),
    ]);
    clearResolveCaches();
    setProjectRealm(join(dir, "main.ts"));
    expect(resolveProjectModule(join(dir, "main.ts"), "#meta")).toBe(join(lib, "meta.mjs"));
    // The declaration alone stays a types-only answer.
    await rm(join(lib, "meta.mjs"));
    clearResolveCaches();
    setProjectRealm(join(dir, "main.ts"));
    expect(resolveProjectModule(join(dir, "main.ts"), "#meta")).toBe(join(lib, "meta.d.mts"));
  } finally {
    clearResolveCaches();
    await rm(dir, { recursive: true, force: true });
  }
});

const RUNTIME_EXPORT_CONDITIONS = new Set(["import", "node", "default"]);

test("an exports pattern tie goes to the longer key, as Node's PATTERN_KEY_COMPARE says", () => {
  // "./foo.mjs" matches both "./*" and "./*.mjs": the equal literal prefix
  // ("./") breaks toward the longer key, so the .mjs pattern's target wins.
  const shorterFirst = { "./*": "./fallback/*.js", "./*.mjs": "./esm/*.mjs" };
  const longerFirst = { "./*.mjs": "./esm/*.mjs", "./*": "./fallback/*.js" };
  expect(resolveExports(shorterFirst, "./foo.mjs", RUNTIME_EXPORT_CONDITIONS)).toBe(
    "./esm/foo.mjs",
  );
  expect(resolveExports(longerFirst, "./foo.mjs", RUNTIME_EXPORT_CONDITIONS)).toBe("./esm/foo.mjs");
  // The tie only breaks after the literal prefix: a longer key behind a
  // shorter prefix still loses to the deeper prefix.
  expect(
    resolveExports(
      { "./*": "./fallback/*", "./lib/*.js": "./lib/*.js" },
      "./lib/a.js",
      RUNTIME_EXPORT_CONDITIONS,
    ),
  ).toBe("./lib/a.js");
});

test("an exports key with more than one '*' is not a pattern", () => {
  // Node's PATTERN_KEY_COMPARE ignores a key whose last '*' is not its first,
  // so "./a/*" takes the "./*" pattern instead of the "./*/*" key.
  const exports = { "./*/*": "./deep/*", "./*": "./fallback/*" };
  expect(resolveExports(exports, "./a/*", RUNTIME_EXPORT_CONDITIONS)).toBe("./fallback/a/*");
  expect(resolveExports({ "./*/*": "./deep/*" }, "./a/*", RUNTIME_EXPORT_CONDITIONS)).toBeNull();
});
