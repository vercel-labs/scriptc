/* The static symbol-table fold asks one question per table: did anything in
 * the program write the table, read it dynamically, or hand the class to code
 * that could? Every path that does has to block the fold, or a program would
 * read a symbol the mutation changed as the literal it was built from. The
 * proof is answered from one shared whole-program index now, so this test
 * walks the paths the old per-table rescan looked for, one program each, and
 * reads the answer off the IR: a folded computed key names its field
 * `%symbol:Symbol(<description>)`, an unfolded one does not. */
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile, deserializeModule } from "../../index.js";
import type { IrModule } from "../../ir/ir.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const TABLE = `
class Table {
  static readonly Symbol = {
    Name: Symbol.for("table.name"),
    Count: 1,
  };
}
`;

async function folded(mutation: string): Promise<{ folded: boolean; ok: boolean }> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "scriptc-table-fold-")));
  dirs.push(dir);
  const entry = join(dir, "main.ts");
  await writeFile(
    entry,
    `${TABLE}
${mutation}
class C {
  [Table.Symbol.Name] = 1;
}
console.log(Object.getOwnPropertyNames(new C()).length);
`,
  );
  const outPath = join(dir, "main.ir.json");
  const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
  if (!result.ok) return { folded: false, ok: false };
  const mod: IrModule = deserializeModule(await readFile(outPath, "utf8"));
  const cls = mod.classes?.find((c) => c.name.endsWith(".C") || c.name === "C");
  if (cls === undefined) return { folded: false, ok: false };
  return { folded: cls.fields.some((f) => f.name.startsWith("%symbol:Symbol(")), ok: true };
}

test("a table nothing touches folds", async () => {
  const answer = await folded("");
  expect(answer.ok).toBe(true);
  expect(answer.folded).toBe(true);
});

const paths: [string, string][] = [
  ["dot write", `(Table.Symbol as Record<string, unknown>).Name = Symbol.for("other");`],
  ["delete", `delete (Table.Symbol as Record<string, unknown>).Name;`],
  ["increment", `(Table.Symbol as Record<string, number>).Count++;`],
  ["bracket write", `(Table.Symbol as Record<string, unknown>)["Name"] = Symbol.for("other");`],
  [
    "bracket read",
    `const k = (Table.Symbol as Record<string, unknown>)[process.env["N"] ?? "Name"];`,
  ],
  ["Object.assign on the table", `Object.assign(Table.Symbol, { Name: Symbol.for("other") });`],
  [
    "Object.defineProperty on the class",
    `Object.defineProperty(Table, "Symbol", { value: Table.Symbol });`,
  ],
  ["Reflect.set on the class", `Reflect.set(Table, "Symbol", Table.Symbol);`],
  ["alias escape", `const alias = Table.Symbol;`],
];

for (const [name, mutation] of paths) {
  test(`a table mutated through ${name} does not fold`, async () => {
    const answer = await folded(mutation);
    // Blocked folding means the computed key has no lowering at all, so the
    // program refuses with the computed-key diagnostic instead of compiling
    // with a literal that the mutation would have invalidated.
    expect(answer.folded, "the computed key is not folded").toBe(false);
    expect(answer.ok, "the computed key refuses").toBe(false);
  });
}
