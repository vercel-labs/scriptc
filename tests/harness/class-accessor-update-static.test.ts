/* A typed bracket accessor update (c["value"]++) stays on the static
 * getter/setter path unless the program can have replaced the property: the
 * dynamic keyed read and own-descriptor write are only needed for a name the
 * method census recorded as defined on an instance (Object.defineProperty)
 * or replaced somewhere. This pins the emitted IR of both cases, so the
 * static case cannot silently regress into a checked-dynamic box. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests/class-accessor-update-static");

async function emittedIr(name: string, source: string): Promise<string> {
  const outDir = join(cacheDir, name);
  mkdirSync(outDir, { recursive: true });
  const sourcePath = join(outDir, "main.ts");
  writeFileSync(sourcePath, source);
  const result = await compile(sourcePath, {
    outPath: join(outDir, "program"),
    outDir,
    backend: "llvm",
    emitIr: true,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  if (result.irPath === undefined) throw new Error("compile did not emit IR");
  return readFileSync(result.irPath, "utf8");
}

const counter = `class Counter {
  private _n = 0;
  get value(): number { return this._n; }
  set value(v: number) { this._n = v; }
}
const c = new Counter();
`;

test(
  "a plain typed bracket accessor update keeps the static getter and setter",
  { timeout: 300_000 },
  async () => {
    const ir = await emittedIr("plain", `${counter}c["value"]++;\nconsole.log(c.value);\n`);
    expect(ir).toContain("Counter.get:value");
    expect(ir).toContain("Counter.set:value");
    expect(ir).not.toContain("dynKeyGet");
    expect(ir).not.toContain("incrementAccessorReceiver");
  },
  300_000,
);

test(
  "a replaced instance accessor takes the dynamic keyed read and descriptor write",
  { timeout: 300_000 },
  async () => {
    const ir = await emittedIr(
      "replaced",
      `${counter}Object.defineProperty(c, "value", { configurable: true, get() { return 41; }, set(v: number) { this._n = v; } });\nc["value"]++;\nconsole.log(c.value);\n`,
    );
    expect(ir).toContain("dynKeyGet");
    expect(ir).toContain("incrementAccessorReceiver");
    expect(ir).toContain("dyn.bagSet");
  },
  300_000,
);
