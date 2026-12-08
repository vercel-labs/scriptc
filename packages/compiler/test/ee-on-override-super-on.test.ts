import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule, validateModule } from "../src/index.js";

/** A chain where the derived override stores `super.on(event, listener)` in a
 * local before returning it: the checker types the expression as the derived
 * `this`, so the stored value and the return keep that view. */
const STORED_SUPER_ON = `
import { EventEmitter } from "node:events";
class Base extends EventEmitter {
  on(event: string, listener: () => void): this {
    return super.on(event, listener);
  }
}
class Derived extends Base {
  on(event: string, listener: () => void): this {
    const forwarded = super.on(event, listener);
    return forwarded;
  }
}
const derived = new Derived();
derived.on("x", () => console.log("x"));
derived.emit("x");
`;

/** A base-typed registration whose listener declares more required
 * parameters than the descendant override's listener slot. */
const WIDER_LISTENER = `
import { EventEmitter } from "node:events";
class Base extends EventEmitter {
  on(event: string, listener: (n: number) => void): this {
    return super.on(event, listener);
  }
}
class Derived extends Base {
  on(event: string, listener: (n: number) => void): this {
    return this;
  }
}
function attach(target: EventEmitter): EventEmitter {
  return target.on("count", (n: number, label: string) => console.log(n, label));
}
attach(new Derived());
`;

/** Compile `source` to IR, handing back the deserialized module when the
 * build reaches it. */
async function compileIr(source: string) {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-ee-on-override-"));
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, source);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    const mod = result.ok ? deserializeModule(await readFile(outPath, "utf8")) : null;
    return { result, mod };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("storing super.on in a derived on override lowers to valid IR", async () => {
  const { result, mod } = await compileIr(STORED_SUPER_ON);
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  expect(validateModule(mod!)).toEqual([]);
  // The forward through the ancestor's slot answers the topmost override
  // class, and the expression holds the derived `this` the checker assigned.
  let derivedViews = 0;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const node = value as {
      kind?: unknown;
      type?: { kind?: unknown; className?: unknown };
      value?: unknown;
    };
    const inner = node.value as { kind?: unknown; callee?: unknown } | undefined;
    if (
      node.kind === "downcast" &&
      node.type?.kind === "object" &&
      node.type.className === "Derived" &&
      inner?.kind === "call" &&
      inner.callee === "%Base.on:override"
    )
      derivedViews++;
    for (const child of Object.values(value)) visit(child);
  };
  visit(mod!.functions);
  expect(derivedViews).toBe(1);
});

test("a listener wider than the override's slot is refused by name, not by an IR error", async () => {
  const { result } = await compileIr(WIDER_LISTENER);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  const codes = result.diagnostics.map((d) => d.code);
  expect(codes).not.toContain("SC9001");
  expect(codes).toContain("SC1090");
  const refused = result.diagnostics.find((d) => d.code === "SC1090");
  expect(refused?.message).toContain("'Base'");
  expect(refused?.message).toContain("listener");
});
