/* once() called through an untyped value on an EventEmitter subclass that
 * overrides on(). Node's once() registers its wrapper through `this.on`, so
 * the override observes the registration and can install authorization or
 * accounting there. The compiled runtime registration entry points add the
 * wrapper to the listener table directly and cannot route it through the
 * compiled override, so the call is refused with SC2020 instead of silently
 * bypassing it (the typed path refuses the same shape at compile time). A
 * plain emitter, with no override in the hierarchy, keeps registering. */
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const cacheDir = join(
  repoRoot,
  "node_modules/.cache/scriptc-tests/emitter-once-override",
  sanitize ? "san" : "plain",
);

async function runSource(name: string, source: string): Promise<string> {
  const outDir = join(cacheDir, name);
  mkdirSync(outDir, { recursive: true });
  const sourcePath = join(outDir, "main.ts");
  writeFileSync(sourcePath, source);
  const result = await compile(sourcePath, {
    outPath: join(outDir, "program"),
    outDir,
    backend: "llvm",
    sanitize,
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  const run = await execFileAsync(result.binaryPath, [], { timeout: 30_000 });
  return run.stdout.trim();
}

const subclass = `import { EventEmitter } from "node:events";
class AuditedEmitter extends EventEmitter {
  calls = 0;
  on(name: string | symbol, listener: (...args: any[]) => void): this {
    this.calls++;
    return super.on(name, listener);
  }
}
const emitter = new AuditedEmitter();
const untyped = emitter as any;
let fired = 0;
try {
  untyped.EMITTER_METHOD("x", () => { fired++; });
  emitter.emit("x");
  console.log("registered calls=" + emitter.calls + " fired=" + fired);
} catch (error) {
  console.log("refused " + (error as { code?: string }).code + " calls=" + emitter.calls);
}
`;

test("once through an untyped value on an on()-overriding emitter is refused", async () => {
  expect(await runSource("once", subclass.replace("EMITTER_METHOD", "once"))).toBe(
    "refused SC2020 calls=0",
  );
}, 120_000);

test("prependOnceListener through an untyped value on an on()-overriding emitter is refused", async () => {
  expect(
    await runSource("prepend-once", subclass.replace("EMITTER_METHOD", "prependOnceListener")),
  ).toBe("refused SC2020 calls=0");
}, 120_000);

test("once through an untyped value on a plain emitter keeps registering", async () => {
  const source = `import { EventEmitter } from "node:events";
const emitter = new EventEmitter();
const untyped = emitter as any;
let fired = 0;
untyped.once("x", () => { fired++; });
emitter.emit("x");
emitter.emit("x");
console.log("fired=" + fired);
`;
  expect(await runSource("plain", source)).toBe("fired=1");
}, 120_000);
