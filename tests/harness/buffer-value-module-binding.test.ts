/* The Buffer constructor read as a VALUE in a JavaScript module and shared
 * through an export keeps a checked-dynamic module global. `export let
 * BufferRuntime = globalThis.Buffer ?? portableBuffer` — the portable
 * fallback runtimes install — used to be adopted as an `%init` local: no
 * importing module can read that storage, so every imported read, and each
 * of its `from` / `isBuffer` / `concat` calls, deferred to a runtime SC2020
 * fence ("'BufferConstructor.from' ... has no scriptc lowering yet"). The
 * binding now registers the DYN global the read already lowers to
 * (`buffer.constructor`, the runtime's Buffer-as-a-value statics), so the
 * calls dispatch instead of trapping (#5704). */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

interface Compiled {
  readonly ok: boolean;
  /** The runtime fences the module carries (one per deferred statement). */
  readonly fences: readonly string[];
  /** The DYN module globals, by name. */
  readonly dynGlobals: readonly string[];
  readonly diagnostics: readonly string[];
}

/** Compile `files` (entry `main.mjs`) to IR only, the plan's way in. */
async function compiled(files: Readonly<Record<string, string>>): Promise<Compiled> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-buffer-value-"));
  for (const [name, source] of Object.entries(files)) writeFileSync(join(outDir, name), source);
  const result = await compile(join(outDir, "main.mjs"), {
    outputKind: "ir",
    outDir,
    outPath: join(outDir, "main.ir"),
  });
  if (!result.ok)
    return {
      ok: false,
      fences: [],
      dynGlobals: [],
      diagnostics: result.diagnostics.map((d) => `${d.code} ${d.message}`),
    };
  const ir = readFileSync(result.artifact.path, "utf8");
  const parsed = JSON.parse(ir) as {
    globals?: { name: string; type?: { kind: string } }[];
  };
  return {
    ok: true,
    fences: [...ir.matchAll(/"message":\s*"([^"]*)"/g)]
      .map((m) => m[1]!)
      .filter((message) => message.includes("no scriptc lowering yet")),
    dynGlobals: (parsed.globals ?? []).filter((g) => g.type?.kind === "dyn").map((g) => g.name),
    diagnostics: [],
  };
}

/** The portable fallback a runtime installs when the host has no Buffer. */
const PORTABLE_RUNTIME = `const portableBuffer = {
    from(input, encoding) {
        return typeof input === 'string' ? new Uint8Array(Buffer.from(input, encoding ?? 'utf8')) : new Uint8Array(input)
    },
    concat(chunks) {
        return Buffer.concat(chunks)
    },
    isBuffer(value) {
        return value instanceof Uint8Array
    }
}

export let BufferRuntime = globalThis.Buffer ?? portableBuffer
`;

const CALLS_MAIN = `import { BufferRuntime } from './buffer-runtime.mjs'

console.log(BufferRuntime.from('aGk=', 'base64').toString('utf8'))
console.log(BufferRuntime.isBuffer(Buffer.from('x')))
console.log(BufferRuntime.concat([Buffer.from('a'), Buffer.from('b')]).toString('utf8'))
`;

test("the sharable Buffer value keeps a checked module global", async () => {
  const result = await compiled({ "main.mjs": CALLS_MAIN, "buffer-runtime.mjs": PORTABLE_RUNTIME });
  expect(result.diagnostics).toEqual([]);
  expect(result.ok).toBe(true);
  // The exported binding is module storage an importer can reach, not the
  // declaring module's %init local.
  expect(result.dynGlobals).toContain("BufferRuntime");
  expect(result.fences).toEqual([]);
});

test("the imported from/isBuffer/concat calls dispatch instead of trapping", async () => {
  // Each call used to be its own deferred statement: Node answers the
  // Buffer constructor's statics and the compiled module must reach them.
  const result = await compiled({ "main.mjs": CALLS_MAIN, "buffer-runtime.mjs": PORTABLE_RUNTIME });
  expect(result.ok).toBe(true);
  expect(result.fences).toEqual([]);
});

test("a conditional fallback keeps the checked global too", async () => {
  // The bundled spelling (#5704's second reproduction): a `var` whose arms
  // are the stdlib Buffer and a unit value.
  const result = await compiled({
    "main.mjs": `import { decode } from './buffer.mjs'
console.log(decode())
`,
    "buffer.mjs": `var dt = new TextDecoder('utf-8', { ignoreBOM: true }),
    ut = new TextEncoder(),
    lt = typeof process < 'u' && 'node' === process?.release?.name && !!process.versions?.node && !process.versions.bun && !process.versions.deno,
    pt = lt ? globalThis.Buffer : void 0

export function decode() {
    return pt.from('aGk=', 'base64').toString('utf8')
}
`,
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.ok).toBe(true);
  expect(result.dynGlobals).toContain("pt");
  expect(result.fences).toEqual([]);
});

test("Node answers the same program with the Buffer statics", () => {
  // The oracle the fences diverged from: `hi`, `true`, `ab`.
  const dir = mkdtempSync(join(tmpdir(), "scriptc-buffer-value-node-"));
  writeFileSync(join(dir, "main.mjs"), CALLS_MAIN);
  writeFileSync(join(dir, "buffer-runtime.mjs"), PORTABLE_RUNTIME);
  const stdout = execFileSync(process.execPath, [join(dir, "main.mjs")], { encoding: "utf8" });
  expect(stdout).toBe("hi\ntrue\nab\n");
});
