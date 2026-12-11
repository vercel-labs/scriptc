import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkPreflight, loadProgram } from "./program-node.js";

/** A temporary module project; the entry is the JavaScript or TypeScript
 * file the preflight check starts from. */
function diagnostics(files: Record<string, string>, entry: string) {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-call-argument-"));
  writeFileSync(join(directory, "package.json"), '{"type":"module"}');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  const load = loadProgram(join(directory, entry));
  try {
    return checkPreflight(load);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

const DOCUMENTED_LIBRARY = `/** @param {{ a: number, b: number, c: number }} value */
export function total(value) { return value.a + value.b + value.c; }
`;

const CALLER = `import { total } from "./library.js";
const partial = { a: 1 };
console.log(total(partial));
`;

test("an unchecked JavaScript caller may pass a record missing documented properties", () => {
  expect(diagnostics({ "library.js": DOCUMENTED_LIBRARY, "main.js": CALLER }, "main.js")).toEqual(
    [],
  );
});

test("a checked JavaScript caller keeps the missing-property diagnostic", () => {
  const kept = diagnostics(
    { "library.js": DOCUMENTED_LIBRARY, "main.js": `// @ts-check\n${CALLER}` },
    "main.js",
  );
  expect(kept.some((d) => d.message.includes("a value lacking a required property"))).toBe(true);
});

test("a TypeScript caller keeps the missing-property diagnostic", () => {
  const kept = diagnostics({ "library.js": DOCUMENTED_LIBRARY, "main.ts": CALLER }, "main.ts");
  expect(kept.some((d) => d.message.includes("missing"))).toBe(true);
});

test("a TypeScript callee keeps the missing-property diagnostic", () => {
  const kept = diagnostics(
    {
      "library.ts": `export function total(value: { a: number, b: number, c: number }) {
  return value.a + value.b + value.c;
}
`,
      "main.js": CALLER,
    },
    "main.js",
  );
  expect(kept.some((d) => d.message.includes("lacking a required property"))).toBe(true);
});

test("a declaration file's runtime sibling is the JavaScript module the caller reaches", () => {
  expect(
    diagnostics(
      {
        "library.js": `export function total(value) { return value.a + value.b + value.c; }
`,
        "library.d.ts": `export function total(value: { a: number; b: number; c: number }): number;
`,
        "main.js": CALLER,
      },
      "main.js",
    ),
  ).toEqual([]);
});
