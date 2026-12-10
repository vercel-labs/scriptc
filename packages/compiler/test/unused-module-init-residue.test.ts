/* A module imported for effect whose top-level work is all inert ends up with
 * an initializer that only checks its loaded flag, plus the module's globals.
 * The strip drops that initializer whole, with its guard and unread globals;
 * the same module with one real effect keeps them. This pins the IR shape of
 * both sides: the initializer count and the module global symbol. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";
import { emitLlvmModule } from "../src/backend/llvm/emitter.js";

async function emit(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-init-residue-"));
  try {
    for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(join(dir, "main.ts"), { outPath, outDir: dir, outputKind: "ir" });
    if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join("\n"));
    return emitLlvmModule(deserializeModule(await readFile(outPath, "utf8")), { pointerBits: 64 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const main = `import "./empty.ts";
import { used } from "./used.ts";

console.log(used());
`;
const used = `export function used(): string {
  return "used";
}
`;

const inits = (ll: string): number =>
  ll.split("\n").filter((line) => /^define internal .*@sc_f__x25_init_\w+\(/.test(line)).length;

test("an initializer whose only work was inert is dropped with its global", async () => {
  const gone = await emit({
    "main.ts": main,
    "used.ts": used,
    "empty.ts": "const folded = 1 + 1;\n",
  });
  // Only the entry initializer remains; the module's global is gone.
  expect(inits(gone)).toBe(2); // the entry and used.ts, not the folded module
  expect(gone).not.toContain("_folded");
});

test("the same module with one effect keeps its initializer and global", async () => {
  const kept = await emit({
    "main.ts": main,
    "used.ts": used,
    "empty.ts": 'const folded = 1 + 1;\nconsole.log("empty", folded);\n',
  });
  expect(inits(kept)).toBe(3);
  expect(kept).toContain("_folded");
});
