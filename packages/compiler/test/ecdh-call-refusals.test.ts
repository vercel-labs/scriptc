// An ECDH handle answers through its prototype chain: Node's
// createECDH("prime256v1").toString() answers "[object Object]", valueOf()
// answers the receiver, hasOwnProperty("x") answers false, and the legacy
// __lookupGetter__ family answers functions. The native handle cannot answer
// through those methods, so a call to one is refused at compile time
// instead of compiling to a TypeError throw. `constructor` is ECDH's own
// prototype method, refused the same way. A spread argument on an unknown
// method is refused before its SpreadElement reaches lowerExpr.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

/** Compiles `source` to IR in a scratch directory. */
async function compileSource(source: string) {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-ecdh-refusals-"));
  try {
    const entry = join(directory, "main.ts");
    writeFileSync(entry, source);
    return await compile(entry, {
      outDir: directory,
      outPath: join(directory, "program.ir"),
      outputKind: "ir",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** The program is refused with SC2020 mentioning `text`, never with the
 * internal compiler error's SC9001. */
async function expectRefusal(source: string, text: string): Promise<void> {
  const result = await compileSource(source);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.diagnostics.map((d) => d.code)).not.toContain("SC9001");
  expect(result.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "SC2020", message: expect.stringContaining(text) }),
    ]),
  );
}

/** Each member's call; the legacy accessor names are not declared on
 * ECDH, so a call to one carries @ts-expect-error. */
const CALLS: readonly (readonly [name: string, statement: string])[] = [
  ["toString", "const result: unknown = ecdh.toString();"],
  ["valueOf", "const result: unknown = ecdh.valueOf();"],
  ["hasOwnProperty", 'const result: unknown = ecdh.hasOwnProperty("x");'],
  ["isPrototypeOf", "const result: unknown = ecdh.isPrototypeOf({});"],
  ["constructor", "const result: unknown = ecdh.constructor();"],
  [
    "__defineGetter__",
    '// @ts-expect-error the member is not on ECDH\nconst result: unknown = ecdh.__defineGetter__("x", () => 1);',
  ],
  [
    "__defineSetter__",
    '// @ts-expect-error the member is not on ECDH\nconst result: unknown = ecdh.__defineSetter__("x", () => {});',
  ],
  [
    "__lookupGetter__",
    '// @ts-expect-error the member is not on ECDH\nconst result: unknown = ecdh.__lookupGetter__("__proto__");',
  ],
  [
    "__lookupSetter__",
    '// @ts-expect-error the member is not on ECDH\nconst result: unknown = ecdh.__lookupSetter__("__proto__");',
  ],
];

test("a prototype method call on an ECDH handle is refused", async () => {
  for (const [name, statement] of CALLS) {
    await expectRefusal(
      `import * as crypto from "node:crypto";
const ecdh = crypto.createECDH("prime256v1");
${statement}
console.log(result);
`,
      `ECDH.${name}`,
    );
  }
});

test("a spread argument on an unknown ECDH method is refused", async () => {
  await expectRefusal(
    `import * as crypto from "node:crypto";
const ecdh = crypto.createECDH("prime256v1");
const xs: unknown[] = [1];
// @ts-expect-error the member is not on ECDH
ecdh.missing(...xs);
`,
    "ECDH.missing with spread arguments",
  );
  await expectRefusal(
    `import * as crypto from "node:crypto";
const ecdh = crypto.createECDH("prime256v1");
const xs: unknown[] = [1];
ecdh.constructor(...xs);
`,
    "ECDH.constructor with spread arguments",
  );
});

test("a declared ECDH method still lowers", async () => {
  const result = await compileSource(`import * as crypto from "node:crypto";
const ecdh = crypto.createECDH("prime256v1");
ecdh.generateKeys();
console.log(ecdh.getPublicKey("hex").length);
`);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
});
