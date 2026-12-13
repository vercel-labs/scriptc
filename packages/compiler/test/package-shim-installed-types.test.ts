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
 * The copy serves the entry's declarations as its own, never as an
 * augmentation: a package that declares `declare module "<its own name>"` in
 * its types names the module the entry reads as (the shim), so serving that
 * block as-is merged its declarations back into the shim and ordinary use of
 * a shimmed name fell back to a Node island (hot-shots 8.5.0, #5519). The
 * copy unwraps those blocks, so the shim keeps winning for every name it
 * declares and the program stays native.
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

/** A project with the issue's tsconfig, `node_modules/<packageName>` from
 * `install`, and `main.ts` as its entry. */
function projectWith(
  name: string,
  packageName: string,
  install: (dir: string) => void,
  source: string,
): string {
  const dir = join(scratch, name);
  mkdirSync(join(dir, "node_modules/@types"), { recursive: true });
  symlinkSync(
    realpathSync(join(repoRoot, "node_modules/@types/node")),
    join(dir, "node_modules/@types/node"),
  );
  install(join(dir, "node_modules", packageName));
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

/** Compiling `main` to IR: the diagnostics a program that compiles does not
 * emit, and the Node islands the build ran (none for a shimmed program). */
async function compiled(
  main: string,
): Promise<{ diagnostics: string[]; islands: { packages: string[] } | undefined }> {
  const dir = join(main, "..");
  const result = await compile(main, {
    outDir: dir,
    outPath: join(dir, "main.ir.json"),
    outputKind: "ir",
  });
  return {
    diagnostics: result.ok ? [] : result.diagnostics.map((item) => `${item.code} ${item.message}`),
    islands: result.ok ? result.islands : undefined,
  };
}

/** The diagnostics of compiling `main` to IR: a program that compiles emits
 * none, so every named behavior the source reaches agrees with the shim. */
async function failures(main: string): Promise<string[]> {
  return (await compiled(main)).diagnostics;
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
    const main = projectWith("type-only", "undici", writeUndici, SHIM_ONLY_TYPES);
    expect(await failures(main)).toEqual([]);
  }, 120_000);

  test("keep the shim's type for a name both declare", async () => {
    const main = projectWith(
      "shim-precedence",
      "undici",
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
      "undici",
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
      "undici",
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
        "undici",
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
        "undici",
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

  /** A package named undici at 8.x whose own types augment the package a
   * module augments: its `declare module "undici"` names the module its
   * entry reads as, the shim. */
  function writeSelfAugmentingUndici(dir: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify({ name: "undici", version: "8.12.4", main: "index.js", types: "index.d.ts" }, null, 2)}\n`,
    );
    writeFileSync(join(dir, "index.js"), "module.exports = {};\n");
    writeFileSync(
      join(dir, "index.d.ts"),
      [
        'declare module "undici" {',
        "  export declare class Client {",
        "    constructor(url: string);",
        "    installedOnly: number;",
        "  }",
        "  export interface InstalledOnly {",
        "    n: number;",
        "  }",
        "}",
        "",
        "export {};",
        "",
      ].join("\n"),
    );
  }

  describe("a package that augments itself", () => {
    test("keeps the shim's type for a name the augmentation also declares", async () => {
      const main = projectWith(
        "self-augmentation-precedence",
        "undici",
        writeSelfAugmentingUndici,
        [
          'import { Client } from "undici";',
          'const client = new Client("http://127.0.0.1:1");',
          "console.log(client.installedOnly);",
          "",
        ].join("\n"),
      );
      expect((await compiled(main)).diagnostics).toMatchObject([
        "SC0001 Property 'installedOnly' does not exist on type 'Client'.",
      ]);
    }, 120_000);

    test("serves the augmentation's type-only name", async () => {
      const main = projectWith(
        "self-augmentation-type-only",
        "undici",
        writeSelfAugmentingUndici,
        [
          'import type { InstalledOnly } from "undici";',
          "export type Declared = InstalledOnly;",
          "",
        ].join("\n"),
      );
      expect(await failures(main)).toEqual([]);
    }, 120_000);

    test("keeps a program that only uses the shim native", async () => {
      const main = projectWith(
        "self-augmentation-native",
        "undici",
        writeSelfAugmentingUndici,
        ['import { Client } from "undici";', 'new Client("http://127.0.0.1:1");', ""].join("\n"),
      );
      expect(await compiled(main)).toEqual({ diagnostics: [], islands: undefined });
    }, 120_000);
  });

  describe("real hot-shots 8.5.0 (the thread's reproduction)", () => {
    const vendored = (dir: string): void => {
      cpSync(join(repoRoot, "tests/fixtures/npm/node_modules/hot-shots"), dir, {
        recursive: true,
      });
    };

    test("keeps ordinary StatsD use on the shim, not a Node island", async () => {
      const main = projectWith(
        "hot-shots-statsd",
        "hot-shots",
        vendored,
        [
          'import { StatsD } from "hot-shots";',
          'const client = new StatsD({ host: "127.0.0.1", port: 8125 });',
          'client.increment("ticks");',
          'client.close(() => console.log("closed"));',
          "",
        ].join("\n"),
      );
      expect(await compiled(main)).toEqual({ diagnostics: [], islands: undefined });
    }, 120_000);
  });
});
