import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { probeNodeImportRefusal } from "./npm.js";

test("package exports target refusals match Node's", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "scriptc-package-target-")));
  try {
    const pkgDir = join(dir, "node_modules", "dirpkg");
    mkdirSync(join(pkgDir, "dist"), { recursive: true });
    mkdirSync(join(pkgDir, "space dir"));
    mkdirSync(join(pkgDir, "not-a-file"));
    writeFileSync(join(pkgDir, "dist", "impl.js"), "export {};\n");
    writeFileSync(join(pkgDir, "good.js"), "export {};\n");
    writeFileSync(join(pkgDir, "index.js"), "export {};\n");
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({
        name: "dirpkg",
        version: "1.0.0",
        exports: {
          ".": "./index.js",
          "./dir": "./dist",
          "./space": "./space%20dir",
          "./query": "./dist?query=1#hash",
          "./outside": "../elsewhere/dist",
          "./escape": "./../dist",
          "./segment": "./not-a-file/../dist",
          "./encoded": "./dist%2fignored",
          "./fallback": ["./not-a-file/../dist", "./good.js"],
          "./fallbackBad": ["./not-a-file/../dist", "../elsewhere/dist"],
          "./nullReset": ["../elsewhere/dist", null],
          "./conditionInvalid": { node: "../elsewhere/dist", default: "./good.js" },
          "./conditionThenBad": [
            { node: "../elsewhere/dist", default: "./good.js" },
            "../elsewhere/dist",
          ],
        },
      }),
    );
    const importer = join(dir, "main.mjs");
    writeFileSync(
      importer,
      `const results = [];
for (const specifier of JSON.parse(process.argv[2])) {
  try {
    await import(specifier);
    results.push(null);
  } catch (error) {
    results.push({
      name: error.name,
      code: error.code,
      message: error.message,
      url: error.url ?? null,
    });
  }
}
process.stdout.write(JSON.stringify(results));
`,
    );
    const specifiers = [
      "dirpkg",
      "dirpkg/dir",
      "dirpkg/space",
      "dirpkg/query",
      "dirpkg/outside",
      "dirpkg/escape",
      "dirpkg/segment",
      "dirpkg/encoded",
      "dirpkg/fallback",
      "dirpkg/fallbackBad",
      "dirpkg/nullReset",
      "dirpkg/conditionInvalid",
      "dirpkg/conditionThenBad",
    ];
    const node = JSON.parse(
      execFileSync(process.execPath, [importer, JSON.stringify(specifiers)], {
        cwd: dir,
        encoding: "utf8",
      }),
    ) as unknown[];
    const probed = specifiers.map((specifier) => {
      const refusal = probeNodeImportRefusal(importer, specifier);
      return refusal === null
        ? null
        : {
            name: refusal.errorName ?? "Error",
            code: refusal.code,
            message: refusal.message,
            url: refusal.url ?? null,
          };
    });
    expect(Object.fromEntries(specifiers.map((s, i) => [s, probed[i]]))).toEqual(
      Object.fromEntries(specifiers.map((s, i) => [s, node[i]])),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
