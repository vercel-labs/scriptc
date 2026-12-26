import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  npmStaticFsShadow,
  npmStaticIneligibleReason,
  npmStaticTransformPkgJson,
  setNpmStaticPackages,
} from "./npm-static.js";
import { resolveExports } from "./resolve.js";
import { SCRIPTC_CONDITION } from "./scriptc-condition.js";
import type { FrontendServices } from "./services.js";
import { runFrontend } from "./pipeline.js";
import { loadProgram } from "./program-node.js";

test("an unreadable runtime entry is an eligibility refusal", async () => {
  const dir = await mkdtemp("/tmp/scriptc-npm-static-unreadable-");
  try {
    const root = join(dir, "node_modules", "example");
    expect(npmStaticIneligibleReason("example", `${root}/index.d.ts`, `${root}/index.js`)).toBe(
      `its runtime entry ${root}/index.js cannot be read`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a hoisted node condition leaves no types claim behind", () => {
  // uuid 14: the node object carries its own "types" key. Left in place,
  // tsgo maps the hidden declaration to its same-stem browser build.
  const pkg: Record<string, unknown> = {
    types: "./dist/index.d.ts",
    exports: {
      ".": {
        node: { types: "./dist/index.d.ts", default: "./dist-node/index.js" },
        default: "./dist/index.js",
      },
      "./package.json": "./package.json",
    },
  };
  npmStaticTransformPkgJson(pkg);
  expect(pkg).toEqual({
    exports: {
      ".": { default: "./dist-node/index.js" },
      "./package.json": "./package.json",
    },
  });
});

test("a dual package's ESM build answers the import conditions", () => {
  // rxjs 7.8.2 publishes both builds: Node's own import conditions resolve
  // the "node" target (CommonJS), while the ESM build of the same package is
  // the one this compiler selects for native code. A native executable is not
  // Node's require machinery, so the import slot takes the package's ES
  // module build and require keeps Node's.
  const pkg: Record<string, unknown> = {
    types: "./dist/types/index.d.ts",
    exports: {
      ".": {
        types: "./dist/types/index.d.ts",
        node: "./dist/cjs/index.js",
        require: "./dist/cjs/index.js",
        es2015: "./dist/esm/index.js",
        default: "./dist/esm5/index.js",
      },
    },
  };
  npmStaticTransformPkgJson(pkg);
  const exportsMap = pkg["exports"];
  expect(resolveExports(exportsMap, ".", new Set(["import", "default", SCRIPTC_CONDITION]))).toBe(
    "./dist/esm/index.js",
  );
  expect(resolveExports(exportsMap, ".", new Set(["require", "default", SCRIPTC_CONDITION]))).toBe(
    "./dist/cjs/index.js",
  );
});

test("the first matching manifest key answers the import slot", () => {
  // "node" is the only key the native pass skips. Every other import-eligible
  // key keeps the position the package gave it, so a manifest that lists
  // "module" before "es2015" answers with "module", and one that lists
  // "default" first keeps "default" even though it publishes an ESM build.
  const moduleFirst: Record<string, unknown> = {
    exports: { ".": { module: "./esm5/index.js", es2015: "./esm/index.js" } },
  };
  npmStaticTransformPkgJson(moduleFirst);
  expect(
    resolveExports(moduleFirst["exports"], ".", new Set(["import", "default", SCRIPTC_CONDITION])),
  ).toBe("./esm5/index.js");

  const defaultFirst: Record<string, unknown> = {
    exports: { ".": { default: "./index.js", es2015: "./esm/index.js" } },
  };
  npmStaticTransformPkgJson(defaultFirst);
  expect(
    resolveExports(defaultFirst["exports"], ".", new Set(["import", "default", SCRIPTC_CONDITION])),
  ).toBe("./index.js");
});

test("an ESM condition answers ahead of a later default-only build", () => {
  // A manifest that names its ES module build under "module" (the other
  // bundler convention) answers the import slot with it, not with the
  // "default" build that follows.
  const pkg: Record<string, unknown> = {
    exports: {
      ".": {
        module: "./esm/index.js",
        default: "./index.js",
      },
    },
  };
  npmStaticTransformPkgJson(pkg);
  expect(
    resolveExports(pkg["exports"], ".", new Set(["import", "default", SCRIPTC_CONDITION])),
  ).toBe("./esm/index.js");
});

test("a condition slot that is not a plain string is left as Node answers it", () => {
  // An array target and a nested condition object each keep the resolution
  // Node gives them, order included, even beside an ESM condition: nothing
  // here rewrites them.
  const arrayTarget: Record<string, unknown> = {
    exports: { ".": { import: ["./explicit.mjs"], es2015: "./esm/index.js" } },
  };
  npmStaticTransformPkgJson(arrayTarget);
  expect(
    resolveExports(arrayTarget["exports"], ".", new Set(["import", "default", SCRIPTC_CONDITION])),
  ).toBe("./explicit.mjs");

  const nestedFirst: Record<string, unknown> = {
    exports: {
      ".": { import: { default: "./a.mjs", import: "./b.mjs" }, es2015: "./esm/index.js" },
    },
  };
  npmStaticTransformPkgJson(nestedFirst);
  expect(
    resolveExports(nestedFirst["exports"], ".", new Set(["import", "default", SCRIPTC_CONDITION])),
  ).toBe("./a.mjs");
});

test("a pattern target keeps Node's answer for import and require", () => {
  // A wildcard subpath names a file pattern, not one file, so the ESM
  // condition beside it changes nothing: the node branch still answers.
  const pkg: Record<string, unknown> = {
    exports: {
      "./feature/*": {
        es2015: "./dist/esm/*.js",
        node: "./dist/cjs/*.js",
        default: "./dist/cjs/*.js",
      },
    },
  };
  npmStaticTransformPkgJson(pkg, false, () => true);
  expect(
    resolveExports(
      pkg["exports"],
      "./feature/a",
      new Set(["import", "default", SCRIPTC_CONDITION]),
    ),
  ).toBe("./dist/cjs/a.js");
  expect(
    resolveExports(
      pkg["exports"],
      "./feature/a",
      new Set(["require", "default", SCRIPTC_CONDITION]),
    ),
  ).toBe("./dist/cjs/a.js");
});

test("a missing import candidate leaves the require target as it was", () => {
  // The nested "default" branch carries separate import and require targets,
  // beside an ESM condition. Its import target is not installed, and that
  // must not move the require answer: a require() edge keeps ./working.cjs.
  const pkg: Record<string, unknown> = {
    exports: {
      ".": {
        default: { require: "./working.cjs", import: "./unshipped.mjs" },
        module: "./dist/index.mjs",
        node: "./node.cjs",
      },
    },
  };
  npmStaticTransformPkgJson(pkg, false, (target) => target !== "./unshipped.mjs");
  expect(
    resolveExports(pkg["exports"], ".", new Set(["require", "default", SCRIPTC_CONDITION])),
  ).toBe("./working.cjs");
});

test("a plain ESM target the package does not ship keeps Node's branch", () => {
  // A manifest can name an ESM build that is not installed (a broken or
  // partially published tree). A plain candidate the package cannot load is
  // not taken, so the node branch keeps answering imports.
  const pkg: Record<string, unknown> = {
    exports: {
      ".": {
        node: "./dist/index.cjs",
        require: "./dist/index.cjs",
        module: "./dist/missing.mjs",
        default: "./dist/index.cjs",
      },
    },
  };
  npmStaticTransformPkgJson(pkg, false, (target) => target !== "./dist/missing.mjs");
  expect(
    resolveExports(pkg["exports"], ".", new Set(["import", "default", SCRIPTC_CONDITION])),
  ).toBe("./dist/index.cjs");
});

test("a manifest with no ESM condition keeps Node's build for imports", () => {
  // yaml's shape: no ES module condition at all, so the hoisted "node"
  // target still answers import sites, exactly as before.
  const pkg: Record<string, unknown> = {
    exports: {
      ".": {
        types: "./dist/index.d.ts",
        node: "./dist/index.js",
        default: "./browser/index.js",
      },
    },
  };
  npmStaticTransformPkgJson(pkg);
  expect(
    resolveExports(pkg["exports"], ".", new Set(["import", "default", SCRIPTC_CONDITION])),
  ).toBe("./dist/index.js");
});

test("a program importing a dual package loads its ESM build", async () => {
  // The end-to-end shape of the transform above: an opted-in package that
  // ships both builds puts its ES module build in the program, so the
  // program loads the file Node's own conditions would not have chosen.
  const dir = await mkdtemp("/tmp/scriptc-npm-static-dual-");
  try {
    const root = join(dir, "node_modules", "dual");
    await mkdir(join(root, "dist", "types"), { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "dual",
        version: "1.0.0",
        exports: {
          ".": {
            types: "./dist/types/index.d.ts",
            node: "./dist/index.cjs",
            require: "./dist/index.cjs",
            es2015: "./dist/index.mjs",
            default: "./dist/index.cjs",
          },
        },
      }),
    );
    await writeFile(
      join(root, "dist", "types", "index.d.ts"),
      "export declare function double(n: number): number;\n",
    );
    await writeFile(
      join(root, "dist", "index.cjs"),
      "module.exports.double = function (n) { return n * 2; };\n",
    );
    await writeFile(
      join(root, "dist", "index.mjs"),
      "export function double(n) { return n * 2; }\n",
    );
    await writeFile(
      join(dir, "main.ts"),
      'import { double } from "dual";\nconsole.log(double(2));\n',
    );
    const frontend = runFrontend(join(dir, "main.ts"), loadProgram, ["dual"]);
    try {
      expect(frontend.npmStatic.map((status) => `${status.package}:${status.status}`)).toEqual([
        "dual:static",
      ]);
      const files = [...frontend.sourceTexts().keys()];
      expect(files.some((file) => file.endsWith("/dist/index.mjs"))).toBe(true);
      expect(files.some((file) => file.endsWith("/dist/index.cjs"))).toBe(false);
    } finally {
      frontend.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a package whose ESM target is missing keeps its Node build", async () => {
  // The same package shape with the ESM build not installed: the transform
  // keeps Node's branch, so the program still loads the build the package
  // ships instead of failing to resolve its entry.
  const dir = await mkdtemp("/tmp/scriptc-npm-static-partial-");
  try {
    const root = join(dir, "node_modules", "partial");
    await mkdir(join(root, "dist", "types"), { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        name: "partial",
        version: "1.0.0",
        exports: {
          ".": {
            types: "./dist/types/index.d.ts",
            node: "./dist/index.cjs",
            require: "./dist/index.cjs",
            module: "./dist/index.mjs",
            default: "./dist/index.cjs",
          },
        },
      }),
    );
    await writeFile(
      join(root, "dist", "types", "index.d.ts"),
      "export declare function double(n: number): number;\n",
    );
    await writeFile(
      join(root, "dist", "index.cjs"),
      "module.exports.double = function (n) { return n * 2; };\n",
    );
    await writeFile(
      join(dir, "main.ts"),
      'import { double } from "partial";\nconsole.log(double(2));\n',
    );
    const frontend = runFrontend(join(dir, "main.ts"), loadProgram, ["partial"]);
    try {
      expect(frontend.npmStatic.map((status) => `${status.package}:${status.status}`)).toEqual([
        "partial:static",
      ]);
      const files = [...frontend.sourceTexts().keys()];
      expect(files.some((file) => file.endsWith("/dist/index.cjs"))).toBe(true);
    } finally {
      frontend.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the shadow leaves a package that is not opted in as it is", async () => {
  const dir = await mkdtemp("/tmp/scriptc-npm-static-shadow-");
  try {
    const hidden = join(dir, "node_modules", "hiddenlang");
    await mkdir(join(hidden, "lib", "languages"), { recursive: true });
    await mkdir(join(hidden, "types"), { recursive: true });
    const manifest = join(hidden, "package.json");
    await writeFile(
      manifest,
      '{"name":"hiddenlang","types":"types/index.d.ts","main":"lib/core.js"}',
    );
    // highlight.js 10 ships ONE package .d.ts and types the language
    // subpaths from an ambient block inside it. That block answers a
    // specifier only while the JavaScript file itself stays out of the
    // program, which it does: no file of a package that is not opted in is
    // a program root.
    const declarations = join(hidden, "types", "index.d.ts");
    await writeFile(
      declarations,
      'declare module "hiddenlang/lib/languages/*" { export default function(hljs?: Api): Lang; }\n',
    );
    const core = join(hidden, "lib", "core.js");
    await writeFile(core, "module.exports = { register() {} };\n");
    const php = join(hidden, "lib", "languages", "php.js");
    await writeFile(
      php,
      "/** @param {Api} hljs */\nfunction php(hljs) { return {}; }\nmodule.exports = php;\n",
    );
    // An ES module package, the same way.
    const esm = join(dir, "node_modules", "esmkit");
    await mkdir(join(esm, "lib"), { recursive: true });
    await writeFile(
      join(esm, "package.json"),
      '{"name":"esmkit","type":"module","types":"index.d.ts","main":"lib/core.js"}',
    );
    const esmCore = join(esm, "lib", "core.js");
    await writeFile(esmCore, "export function register() {}\n");
    setNpmStaticPackages(["opted"]);
    try {
      const shadow = npmStaticFsShadow({} as FrontendServices)!;
      for (const file of [php, core, manifest, declarations, esmCore]) {
        expect(shadow.readFile(file)).toBeUndefined();
        expect(shadow.hideFile(file)).toBe(false);
      }
    } finally {
      setNpmStaticPackages([]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an island package is typed by its declarations, not by its JavaScript", async () => {
  const dir = await mkdtemp("/tmp/scriptc-npm-static-shadow-island-");
  try {
    const island = join(dir, "node_modules", "islandlang");
    await mkdir(join(island, "lib", "languages"), { recursive: true });
    await mkdir(join(island, "types"), { recursive: true });
    await writeFile(
      join(island, "package.json"),
      '{"name":"islandlang","types":"types/index.d.ts","main":"lib/core.js"}',
    );
    await writeFile(
      join(island, "types", "index.d.ts"),
      'declare module "islandlang/lib/languages/*" { export default function(hljs?: Api): Lang; }\n',
    );
    const php = join(island, "lib", "languages", "php.js");
    await writeFile(php, "/** @param {Api} hljs */\nmodule.exports = function php(hljs) {};\n");
    const { setFrontendIslands } = await import("../node-islands/boundary.js");
    // The island package is opted in (its declaration entry types the
    // program) but its bodies run in Node: inference would only add the
    // declared/inferred mix, so its undeclared subpath keeps the implicit-any
    // surface.
    setNpmStaticPackages(["islandlang"]);
    setFrontendIslands(new Set(["islandlang"]));
    try {
      expect(npmStaticFsShadow({} as FrontendServices)!.readFile(php)).toContain(
        "module.exports = (() => { let u; return u; })();",
      );
    } finally {
      setFrontendIslands(new Set());
      setNpmStaticPackages([]);
    }
    // A package that is NOT judged an island keeps its inferred JavaScript.
    setNpmStaticPackages(["islandlang"]);
    try {
      expect(npmStaticFsShadow({} as FrontendServices)!.readFile(php)).toBeUndefined();
    } finally {
      setNpmStaticPackages([]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
