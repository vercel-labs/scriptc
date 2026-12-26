/* A computed key that names a registry entry (`Symbol.for`) folds the entry's
 * symbol into the class layout. The binding that named it is still READ by
 * Node when the class statement runs, so the statement checks that binding's
 * initialization. One registry description usually has one binding, but two
 * bindings can name the same entry, and then each of them is a different
 * read: the check has to cover the one that is still uninitialized, not a
 * representative chosen when the entry was first folded. */
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../../index.js";

/** The names every `module.tdzCheck` intrinsic in the module's IR reports. */
function tdzCheckNames(value: unknown, names: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) tdzCheckNames(item, names);
    return names;
  }
  if (value === null || typeof value !== "object") return names;
  const node = value as Record<string, unknown>;
  if (node["kind"] === "intrinsic" && node["name"] === "module.tdzCheck") {
    const args = node["args"];
    if (Array.isArray(args)) {
      const name = (args[1] as Record<string, unknown> | undefined)?.["value"];
      if (typeof name === "string") names.push(name);
    }
  }
  for (const child of Object.values(node)) tdzCheckNames(child, names);
  return names;
}

async function lowered(files: Record<string, string>): Promise<string[]> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-registry-tdz-")));
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
  const outPath = join(dir, "main.ir.json");
  const result = await compile(join(dir, "main.ts"), { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok)
    throw new Error(
      `program refused: ${result.diagnostics.map((d) => `${d.code} ${d.message}`).join("; ")}`,
    );
  return tdzCheckNames(JSON.parse(await readFile(outPath, "utf8")));
}

const MAIN = `import { start } from "./b.ts";\nconsole.log(start());\n`;

test("each binding of one registry entry keeps its own initialization check", async () => {
  // a runs while b is still evaluating, so b's KEY is in its temporal dead
  // zone at a's class statements; Node throws a ReferenceError for it. The
  // initialized OTHER names the same registry entry, and it is folded first.
  const names = await lowered({
    "main.ts": MAIN,
    "a.ts": `import { KEY } from "./b.ts";

const OTHER = Symbol.for("dup.name");

class Early {
  [OTHER] = "early";
}

class Holder {
  [KEY] = "value";
}

export function build(): string {
  return new Holder()[KEY] as string;
}
`,
    "b.ts": `import { build } from "./a.ts";

export const KEY = Symbol.for("dup.name");

export function start(): string {
  return build();
}
`,
  });
  expect(names).toContain("KEY");
});

test("an initialized binding of the entry needs no check", async () => {
  // Both names are declared in the module that runs first, so neither read
  // can reach an uninitialized binding and the class statement checks none.
  const names = await lowered({
    "main.ts": MAIN,
    "a.ts": `const OTHER = Symbol.for("dup.name");

class Early {
  [OTHER] = "early";
}

export function build(): string {
  return new Early()[OTHER] as string;
}
`,
    "b.ts": `import { build } from "./a.ts";

export const KEY = Symbol.for("dup.name");

export function start(): string {
  return build() + KEY.description;
}
`,
  });
  expect(names).not.toContain("OTHER");
});

test("one class's two fields keep the checks of both keys they read", async () => {
  // Both fields fold the same registry entry, but each reads a binding of its
  // own: `OTHER` is initialized here and `KEY` is still in b's temporal dead
  // zone, so the class statement has to check both. Recording only the first
  // field's binding drops the check that throws in Node.
  const names = await lowered({
    "main.ts": MAIN,
    "a.ts": `import { KEY } from "./b.ts";

const OTHER = Symbol.for("dup.fields");

class Holder {
  [OTHER] = "early";
  [KEY] = "value";
}

export function build(): string {
  return new Holder()[KEY] as string;
}
`,
    "b.ts": `import { build } from "./a.ts";

export const KEY = Symbol.for("dup.fields");

export function start(): string {
  return build();
}
`,
  });
  expect(names).toContain("KEY");
});

test("a subclass that redeclares a registered-symbol field checks its own key", async () => {
  // The base and the subclass name one registry entry, but the subclass's
  // field reads a different binding: `KEY` is still in b's temporal dead zone
  // when a runs, so the subclass's class statement has to check it. Skipping
  // every identity the base already folded let the statement evaluate past the
  // uninitialized binding, where Node throws.
  const names = await lowered({
    "main.ts": MAIN,
    "a.ts": `import { KEY } from "./b.ts";

const BASE = Symbol.for("dup.sub");

class Base {
  [BASE] = "base";
}

class Sub extends Base {
  [KEY] = "sub";
}

export function build(): string {
  return new Sub()[KEY] as string;
}
`,
    "b.ts": `import { build } from "./a.ts";

export const KEY = Symbol.for("dup.sub");

export function start(): string {
  return build();
}
`,
  });
  expect(names).toContain("KEY");
});

test("aliases of one registry entry keep their checks across a hierarchy", async () => {
  // Two const aliases of one registry identity, both in the cyclic module's
  // temporal dead zone while a runs: the base names one, two subclasses name
  // the other. The identity's binding list is shared copy-on-write, so each
  // class still checks the binding its own computed key reads.
  const names = await lowered({
    "main.ts": MAIN,
    "a.ts": `import { KEY_A, KEY_B } from "./b.ts";

class Base {
  [KEY_A] = "base";
}

class First extends Base {
  [KEY_B] = "first";
}

class Second extends Base {
  [KEY_B] = "second";
}

export function build(): string {
  return new First()[KEY_B] as string;
}
`,
    "b.ts": `import { build } from "./a.ts";

export const KEY_A = Symbol.for("alias.k");
export const KEY_B = Symbol.for("alias.k");

export function start(): string {
  return build();
}
`,
  });
  expect(names).toContain("KEY_A");
  expect(names).toContain("KEY_B");
});
