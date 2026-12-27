import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { IrModule } from "../../../ir/ir.js";
import { compile, deserializeModule } from "../../../index.js";

async function compileIr(source: string): Promise<IrModule> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-number-parseint-"));
  try {
    const entry = join(dir, "main.ts");
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    return deserializeModule(await readFile(outPath, "utf8"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every record in the module with the given `kind`, in source order. */
function records(module: IrModule, kind: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (record["kind"] === kind) found.push(record);
    for (const value of Object.values(record)) if (value !== record["loc"]) visit(value);
  };
  visit(module);
  return found;
}

/** The `num.parseInt` calls the program lowers. */
function parseIntCalls(module: IrModule): Record<string, unknown>[] {
  return records(module, "libCall").filter((call) => call["fn"] === "num.parseInt");
}

const DYN_TEXT = `
const env = JSON.parse('{"HEX":"ff","RADIX":"16"}');
`;

test("a radix the call site did not pin is staged before the text converts", async () => {
  const module = await compileIr(
    `${DYN_TEXT}
let radix = 10;
console.log(Number.parseInt(env.HEX, radix));
`,
  );
  const call = parseIntCalls(module)[0]!;
  // Both arguments evaluated into hidden locals first, in source order: the
  // radix expression runs before the text's ToString, where Node runs it.
  const sequence = records(module, "seqExpr").find((each) => each["result"] === call)!;
  const declarations = sequence["stmts"] as { kind: string; localId: string }[];
  expect(declarations.map((stmt) => [stmt.kind, stmt.localId])).toEqual([
    ["varDecl", "%parseIntText.0"],
    ["varDecl", "%parseIntRadix.0"],
  ]);
  // Then the parser's own conversions, on the staged values: ToString on the
  // text, and the radix's ToNumber only when the radix is not a number.
  const [text, staged] = call["args"] as Record<string, unknown>[];
  expect(text!["fn"]).toBe("dyn.toStringCoerce");
  expect(JSON.stringify(text)).toContain("%parseIntText.0");
  expect(JSON.stringify(staged)).toContain("%parseIntRadix.0");
});

test("a coercible radix converts with ToNumber instead of being refused", async () => {
  const module = await compileIr(
    `${DYN_TEXT}
const radixName = "16";
console.log(Number.parseInt(env.HEX, radixName as any));
console.log(Number.parseInt(env.HEX, "16" as any));
console.log(Number.parseInt(env.HEX, true as any));
`,
  );
  const [staged, literal, flag] = parseIntCalls(module);
  // A string variable reads its ToNumber conversion from the staged local.
  expect(JSON.stringify(staged!["args"])).toContain("num.fromString");
  expect(JSON.stringify(staged!["args"])).toContain("%parseIntRadix.0");
  // A literal radix converts where it stands, with no staging.
  expect(JSON.stringify(literal!["args"])).toContain("num.fromString");
  expect(JSON.stringify(literal!["args"])).toContain('"value":"16"');
  // A boolean is ToNumber's 1 or 0.
  expect(JSON.stringify(flag!["args"])).toContain('"kind":"ternary"');
});

test("a number radix keeps the inline parse it always had", async () => {
  const module = await compileIr(`${DYN_TEXT}
console.log(Number.parseInt(env.HEX, 16));
`);
  const call = parseIntCalls(module)[0]!;
  const args = call["args"] as Record<string, unknown>[];
  expect(args[1]).toMatchObject({ kind: "numLit", value: 16 });
  // Nothing is staged for a radix that cannot change.
  expect(JSON.stringify(module)).not.toContain("%parseIntRadix");
  expect(JSON.stringify(module)).not.toContain("%parseIntText");
});
