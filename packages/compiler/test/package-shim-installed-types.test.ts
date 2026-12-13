/* A shimmed package's installed declarations stay available for type-only
 * names (issue #5478).
 *
 * The checker reads the package's declaration entry as a re-export of the
 * shim (package-shims.ts), so a name the installed package declares but the
 * shim does not implement was missing entirely: an erased
 * `import type { Dispatcher1Wrapper } from "undici"` failed its build even
 * though nothing of the package ran. The entry now also serves the installed
 * declarations' types, through a copy of the entry beside it
 * (`index.scriptc-installed.d.ts`), and the shim's exports come first:
 *
 * - a type-only name only the installed package declares resolves;
 * - a name both declare keeps the shim's type, the implementation the
 *   program runs;
 * - using an export the shim does not implement as a value still fails;
 * - a type neither the shim nor the installed package declares still fails
 *   (suppressing the member diagnostic would hide a genuinely absent type).
 *
 * The vendored undici 8.12.4 of the npm differential cases covers the
 * reported shape: undici's own `index.d.ts` re-exports `./types/index`, where
 * the class lives.
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { compile } from "../src/index.js";

const repoRoot = join(import.meta.dirname, "../../..");
const scratch = mkdtempSync(join(tmpdir(), "scriptc-shim-installed-types-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A project with the issue's tsconfig, `node_modules/undici` from
 * `install`, and `main.ts` as its entry. */
function projectWith(name: string, install: (dir: string) => void, source: string): string {
  const dir = join(scratch, name);
  mkdirSync(join(dir, "node_modules/@types"), { recursive: true });
  symlinkSync(
    realpathSync(join(repoRoot, "node_modules/@types/node")),
    join(dir, "node_modules/@types/node"),
  );
  install(join(dir, "node_modules/undici"));
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }\n');
  writeFileSync(
    join(dir, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          target: "ES2024",
          module: "NodeNext",
          strict: true,
          verbatimModuleSyntax: true,
          skipLibCheck: true,
          types: ["node"],
        },
        exclude: ["node_modules"],
      },
      null,
      2,
    )}\n`,
  );
  const main = join(dir, "main.ts");
  writeFileSync(main, source);
  return main;
}

/** The diagnostics of compiling `main` to IR: a program that compiles emits
 * none, so every named behavior the source reaches agrees with the shim. */
async function failures(main: string): Promise<string[]> {
  const dir = join(main, "..");
  const result = await compile(main, {
    outDir: dir,
    outPath: join(dir, "main.ir.json"),
    outputKind: "ir",
  });
  return result.ok ? [] : result.diagnostics.map((item) => `${item.code} ${item.message}`);
}

/** A package named undici at 8.x whose entry re-exports a nested declaration
 * file, as undici's own does, declaring a class the shim implements
 * differently and an interface the shim does not implement at all. */
function writeUndici(dir: string): void {
  mkdirSync(join(dir, "types"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    `${JSON.stringify({ name: "undici", version: "8.12.4", main: "index.js", types: "index.d.ts" }, null, 2)}\n`,
  );
  writeFileSync(join(dir, "index.js"), "module.exports = {};\n");
  writeFileSync(join(dir, "index.d.ts"), "export * from './types/index.js';\n");
  writeFileSync(
    join(dir, "types/index.d.ts"),
    [
      "export declare class Client {",
      "  constructor(url: string);",
      "  installedOnly: number;",
      "}",
      "export interface InstalledOnly {",
      "  n: number;",
      "}",
      "",
    ].join("\n"),
  );
}

const SHIM_ONLY_TYPES = [
  'import { Client } from "undici";',
  'import type { InstalledOnly } from "undici";',
  'const client = new Client("http://127.0.0.1:1");',
  "const installed: InstalledOnly = { n: 1 };",
  "console.log(client, installed.n);",
  "",
].join("\n");

describe("a shimmed package's installed declarations", () => {
  test("serve a name only the installed package declares", async () => {
    const main = projectWith("type-only", writeUndici, SHIM_ONLY_TYPES);
    expect(await failures(main)).toEqual([]);
  }, 120_000);

  test("keep the shim's type for a name both declare", async () => {
    const main = projectWith(
      "shim-precedence",
      writeUndici,
      [
        'import { Client } from "undici";',
        'const client = new Client("http://127.0.0.1:1");',
        "console.log(client.installedOnly);",
        "",
      ].join("\n"),
    );
    expect(await failures(main)).toMatchObject([
      "SC0001 Property 'installedOnly' does not exist on type 'Client'.",
    ]);
  }, 120_000);

  test("refuse an export the shim does not implement as a value", async () => {
    const main = projectWith(
      "value-use",
      writeUndici,
      ['import { InstalledOnly } from "undici";', "console.log(InstalledOnly);", ""].join("\n"),
    );
    expect(await failures(main)).toMatchObject([
      "SC0001 'InstalledOnly' only refers to a type, but is being used as a value here.",
    ]);
  }, 120_000);

  test("refuse a type neither of them declares", async () => {
    const main = projectWith(
      "absent-type",
      writeUndici,
      ['import type { NotDeclared } from "undici";', "export type Absent = NotDeclared;", ""].join(
        "\n",
      ),
    );
    expect(await failures(main)).toMatchObject([
      "SC0001 Module '\"undici\"' has no exported member 'NotDeclared'.",
    ]);
  }, 120_000);

  describe("real undici 8.12.4 (the issue's reproduction)", () => {
    const installed = join(repoRoot, "tests/fixtures/npm/cases/undici8/node_modules/undici");
    const vendored = (dir: string): void => {
      cpSync(installed, dir, { recursive: true });
    };

    test("resolves Dispatcher1Wrapper behind an erased import type", async () => {
      const main = projectWith(
        "undici-type-only",
        vendored,
        [
          'import type { Dispatcher1Wrapper } from "undici";',
          "export type Transport = Dispatcher1Wrapper;",
          'console.log("ok");',
          "",
        ].join("\n"),
      );
      expect(await failures(main)).toEqual([]);
    }, 120_000);

    test("refuses Dispatcher1Wrapper as a value", async () => {
      const main = projectWith(
        "undici-value-use",
        vendored,
        [
          'import { Dispatcher1Wrapper } from "undici";',
          "console.log(new Dispatcher1Wrapper());",
          "",
        ].join("\n"),
      );
      expect(await failures(main)).toEqual([
        "SC0001 Expected 1 arguments, but got 0.",
        "SC0001 'Dispatcher1Wrapper' cannot be used as a value because it was exported using 'export type'.",
      ]);
    }, 120_000);
  });
});
