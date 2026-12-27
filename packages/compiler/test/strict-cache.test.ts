/* Strict mode's own diagnostics (SC6107) are part of a build's result, so a
 * strict build must never be answered from an ordinary build's cache entry
 * (and the other way round): `strict` is part of the executable cache key. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

const DICT_ANY = `
interface Dict { [key: string]: any }
function write(d: Dict): void {
  d.foo = "red";
  d["bar"] = 1;
}
const d: Dict = {};
write(d);
console.log(d.foo, d.bar);
`;

test("a strict build does not reuse an ordinary build's executable entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-strict-cache-"));
  const previous = process.env["SCRIPTC_CACHE_DIR"];
  process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
  try {
    const entry = join(dir, "main.ts");
    await writeFile(entry, DICT_ANY);
    const options = { outDir: join(dir, "out"), outPath: join(dir, "out", "program") };
    const plain = await compile(entry, options);
    expect(plain.ok, plain.ok ? "" : plain.diagnostics.map((d) => d.code).join(",")).toBe(true);
    expect(plain.warnings?.some((warning) => warning.code === "SC6107") ?? false).toBe(false);
    // The same build with --strict: the any-valued dictionary write stays
    // dynamic, which SC6107 reports. An ordinary entry must not answer it.
    const strict = await compile(entry, { ...options, strict: true });
    expect(strict.ok, strict.ok ? "" : strict.diagnostics.map((d) => d.code).join(",")).toBe(true);
    expect(strict.warnings?.some((warning) => warning.code === "SC6107") ?? false).toBe(true);
    // And the strict entry does not answer the ordinary build either.
    const again = await compile(entry, options);
    expect(again.ok).toBe(true);
    expect(again.warnings?.some((warning) => warning.code === "SC6107") ?? false).toBe(false);
  } finally {
    if (previous === undefined) delete process.env["SCRIPTC_CACHE_DIR"];
    else process.env["SCRIPTC_CACHE_DIR"] = previous;
    await rm(dir, { recursive: true, force: true });
  }
}, 300_000);

test("the strict executable cache keys differ from the ordinary keys", async () => {
  const { earlyExecutableCacheKeys } = await import("../src/executable/executable-cache.js");
  const base = {
    entryPath: "/e/main.ts",
    outDir: "/e/out",
    outPath: "/e/out/program",
    emitIr: false,
    sanitize: false,
    backend: "llvm" as const,
    target: "x86_64-unknown-linux-gnu",
    compiler: ["clang"],
    nativeEnvironment: "env",
    nodeVersion: process.version,
    implementation: "impl",
    ffiProfile: null,
    npmStatic: null,
  };
  const plain = earlyExecutableCacheKeys(base);
  const strict = earlyExecutableCacheKeys({ ...base, strict: true });
  expect(strict.entry).not.toBe(plain.entry);
  expect(strict.route).not.toBe(plain.route);
  expect(earlyExecutableCacheKeys({ ...base }).entry).toBe(plain.entry);
});
