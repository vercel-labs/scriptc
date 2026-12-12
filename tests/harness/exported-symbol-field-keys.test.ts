/* A class field keyed by a CommonJS module's exported symbol
 * (`exports.SYM = Symbol("…")`, then `this[exports.SYM] = v`): the key is
 * one identity for the module's evaluation and the export's global holds
 * the value, so the field takes an ordinary hidden slot of the static
 * layout. Compiled with Node islands off, the package is compiled
 * statically; the binary must print what Node does. */
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

const packageMain = `"use strict";
exports.SYM = Symbol("sym");
class Holder {
  constructor(v) {
    this[exports.SYM] = v;
  }
  read() {
    return this[exports.SYM];
  }
}
exports.Holder = Holder;
`;

const program = `import { Holder } from "sym-pkg";

const holder = new Holder(5);
console.log("ok", holder.read());
`;

let dir = "";

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "scriptc-exported-symbol-"));
  mkdirSync(join(dir, "node_modules/sym-pkg"), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module"}\n');
  writeFileSync(join(dir, "main.ts"), program);
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { target: "ES2022", strict: true, skipLibCheck: true } }),
  );
  writeFileSync(
    join(dir, "node_modules/sym-pkg/package.json"),
    '{"name":"sym-pkg","version":"1.0.0","main":"index.js","types":"index.d.ts"}\n',
  );
  writeFileSync(join(dir, "node_modules/sym-pkg/index.js"), packageMain);
  writeFileSync(
    join(dir, "node_modules/sym-pkg/index.d.ts"),
    "export declare const SYM: unique symbol;\nexport declare class Holder {\n  constructor(v: number);\n  read(): number;\n}\n",
  );
});

describe("a field keyed by a module's exported symbol", () => {
  test("compiles statically and reads back what Node reads", async () => {
    const result = await compile(join(dir, "main.ts"), {
      outDir: join(dir, "out"),
      outPath: join(dir, "out/main"),
      sanitize,
      nodeIslands: { mode: "off" },
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    // The package is compiled NATIVELY: the compile option disables Node
    // islands, and the build reports no island for it.
    expect((result as { islands?: { packages: string[] } }).islands?.packages ?? []).toEqual([]);
    const native = await execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: dir });
    expect(native.stdout).toBe("ok 5\n");
    rmSync(dir, { recursive: true, force: true });
  });

  test("a consumer that reassigns the export keeps the refusal", async () => {
    // The symbol can be rotated to revoke access in Node; a fixed static
    // slot cannot model that, so the build refuses the program instead.
    const attackDir = mkdtempSync(join(tmpdir(), "scriptc-exported-symbol-attack-"));
    mkdirSync(join(attackDir, "node_modules/sym-pkg"), { recursive: true });
    writeFileSync(join(attackDir, "package.json"), '{"type":"module"}\n');
    writeFileSync(
      join(attackDir, "node_modules/sym-pkg/package.json"),
      '{"name":"sym-pkg","version":"1.0.0","main":"index.js","types":"index.d.ts"}\n',
    );
    writeFileSync(join(attackDir, "node_modules/sym-pkg/index.js"), packageMain);
    writeFileSync(
      join(attackDir, "node_modules/sym-pkg/index.d.ts"),
      "export declare const SYM: unique symbol;\nexport declare class Holder {\n  constructor(v: number);\n  read(): number;\n}\n",
    );
    writeFileSync(
      join(attackDir, "main.ts"),
      [
        'import { Holder } from "sym-pkg";',
        'import * as pkg from "sym-pkg";',
        "// A consumer replaces the export; instances then answer from the new key.",
        '(pkg as { SYM: symbol }).SYM = Symbol("rotated");',
        "console.log(new Holder(1).read());",
        "",
      ].join("\n"),
    );
    const result = await compile(join(attackDir, "main.ts"), {
      outDir: join(attackDir, "out"),
      outPath: join(attackDir, "out/main"),
      sanitize,
      nodeIslands: { mode: "off" },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected the reassigned export to keep the refusal");
    expect(result.diagnostics.map((d) => d.code)).toContain("SC1090");
    rmSync(attackDir, { recursive: true, force: true });
  });

  test("an instance that can exist before the export assignment keeps the refusal", async () => {
    const earlyDir = mkdtempSync(join(tmpdir(), "scriptc-exported-symbol-early-"));
    mkdirSync(join(earlyDir, "node_modules/sym-pkg"), { recursive: true });
    writeFileSync(join(earlyDir, "package.json"), '{"type":"module"}\n');
    writeFileSync(
      join(earlyDir, "node_modules/sym-pkg/package.json"),
      '{"name":"sym-pkg","version":"1.0.0","main":"index.js","types":"index.d.ts"}\n',
    );
    writeFileSync(
      join(earlyDir, "node_modules/sym-pkg/index.js"),
      [
        '"use strict";',
        "class Holder {",
        "  constructor(v) {",
        "    this[exports.SYM] = v;",
        "  }",
        "  read() {",
        "    return this[exports.SYM];",
        "  }",
        "}",
        "exports.Holder = Holder;",
        "// The key is undefined when this instance is constructed.",
        "new Holder(0);",
        'exports.SYM = Symbol("sym");',
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(earlyDir, "node_modules/sym-pkg/index.d.ts"),
      "export declare const SYM: unique symbol;\nexport declare class Holder {\n  constructor(v: number);\n  read(): number;\n}\n",
    );
    writeFileSync(
      join(earlyDir, "main.ts"),
      'import { Holder } from "sym-pkg";\nconsole.log(new Holder(1).read());\n',
    );
    const result = await compile(join(earlyDir, "main.ts"), {
      outDir: join(earlyDir, "out"),
      outPath: join(earlyDir, "out/main"),
      sanitize,
      nodeIslands: { mode: "off" },
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected the early instance to keep the refusal");
    expect(result.diagnostics.map((d) => d.code)).toContain("SC1090");
    rmSync(earlyDir, { recursive: true, force: true });
  });

  const decl =
    "export declare const SYM: unique symbol;\nexport declare class Holder {\n  constructor(v: number);\n  read(): number;\n}\n";
  const writePackage = (root: string): void => {
    mkdirSync(join(root, "node_modules/sym-pkg"), { recursive: true });
    writeFileSync(join(root, "package.json"), '{"type":"module"}\n');
    writeFileSync(
      join(root, "node_modules/sym-pkg/package.json"),
      '{"name":"sym-pkg","version":"1.0.0","main":"index.js","types":"index.d.ts"}\n',
    );
    writeFileSync(join(root, "node_modules/sym-pkg/index.js"), packageMain);
    writeFileSync(join(root, "node_modules/sym-pkg/index.d.ts"), decl);
  };

  // Every shape that can replace the export through the module object: the
  // static slot cannot model the rotation, so each keeps the refusal.
  const shapes: ReadonlyArray<readonly [string, string]> = [
    ["a property reassignment", '(pkg as { SYM: symbol }).SYM = Symbol("rotated");'],
    ["a computed member write", 'const k: string = "SYM";\n(pkg as any)[k] = Symbol("rotated");'],
    ["a delete", "delete (pkg as any).SYM;"],
    [
      "a defineProperty with a literal key",
      'Object.defineProperty(pkg, "SYM", { value: Symbol("rotated") });',
    ],
    [
      "a defineProperty with a computed key",
      'const k: string = "SYM";\nObject.defineProperty(pkg, k, { value: Symbol("rotated") });',
    ],
    ["an assign of a literal", 'Object.assign(pkg, { SYM: Symbol("rotated") });'],
    [
      "an assign of an unknown source",
      "const source: Record<string, unknown> = {};\nObject.assign(pkg, source);",
    ],
    [
      "a write through an alias",
      'const alias = pkg as any;\nconst k: string = "SYM";\nalias[k] = Symbol("rotated");',
    ],
    [
      "a write through a helper parameter",
      'function rotate(o: any): void {\n  Object.assign(o, { SYM: Symbol("rotated") });\n}\nrotate(pkg);',
    ],
    ["a Reflect.set", 'Reflect.set(pkg, "SYM", Symbol("rotated"));'],
    [
      "a Reflect.defineProperty",
      'Reflect.defineProperty(pkg, "SYM", { value: Symbol("rotated") });',
    ],
    ["a Reflect.deleteProperty", 'Reflect.deleteProperty(pkg, "SYM");'],
    [
      "an Object.defineProperties",
      'Object.defineProperties(pkg, { SYM: { value: Symbol("rotated") } });',
    ],
    [
      "a destructuring assignment target",
      '({ SYM: (pkg as any).SYM } = { SYM: Symbol("rotated") });',
    ],
    ["an escape into a call", "console.log(pkg);"],
  ];
  for (const [what, write] of shapes) {
    test(`a consumer write to the export keeps the refusal: ${what}`, async () => {
      const root = mkdtempSync(join(tmpdir(), "scriptc-exported-symbol-write-"));
      writePackage(root);
      writeFileSync(
        join(root, "main.ts"),
        `import { Holder } from "sym-pkg";\nimport * as pkg from "sym-pkg";\n${write}\nconsole.log(new Holder(1).read());\n`,
      );
      const result = await compile(join(root, "main.ts"), {
        outDir: join(root, "out"),
        outPath: join(root, "out/main"),
        sanitize,
        nodeIslands: { mode: "off" },
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error(`expected the write (${what}) to keep the refusal`);
      expect(result.diagnostics.map((d) => d.code)).toContain("SC1090");
      rmSync(root, { recursive: true, force: true });
    });
  }

  test("a write to another member keeps the static slot", async () => {
    const root = mkdtempSync(join(tmpdir(), "scriptc-exported-symbol-other-"));
    writePackage(root);
    writeFileSync(
      join(root, "main.ts"),
      [
        'import { Holder } from "sym-pkg";',
        'import * as pkg from "sym-pkg";',
        "(pkg as any).OTHER = 1;",
        "const other = (pkg as any).OTHER;",
        "console.log(new Holder(1).read(), other);",
        "",
      ].join("\n"),
    );
    const result = await compile(join(root, "main.ts"), {
      outDir: join(root, "out"),
      outPath: join(root, "out/main"),
      sanitize,
      nodeIslands: { mode: "off" },
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: root });
    expect(native.stdout).toBe("1 1\n");
    rmSync(root, { recursive: true, force: true });
  });

  test("unescaped reads keep the static slot", async () => {
    const root = mkdtempSync(join(tmpdir(), "scriptc-exported-symbol-read-"));
    writePackage(root);
    writeFileSync(
      join(root, "main.ts"),
      [
        'import { Holder } from "sym-pkg";',
        'import * as pkg from "sym-pkg";',
        "const { SYM } = pkg;",
        "const { SYM: renamed } = pkg;",
        "const same = pkg.SYM;",
        "console.log(new Holder(2).read(), typeof SYM, typeof renamed, typeof same);",
        "",
      ].join("\n"),
    );
    const result = await compile(join(root, "main.ts"), {
      outDir: join(root, "out"),
      outPath: join(root, "out/main"),
      sanitize,
      nodeIslands: { mode: "off" },
    });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await execFileAsync(result.binaryPath, [], { encoding: "utf8", cwd: root });
    expect(native.stdout).toBe("2 symbol symbol symbol\n");
    rmSync(root, { recursive: true, force: true });
  });
});
