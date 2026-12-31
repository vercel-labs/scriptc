import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../../../index.js";

/** A program whose `localpkg` dependency is unchecked JavaScript, the shape a
 * published package ships: the checker infers its parameter types, and the
 * `.bind` on `encodeInto` types as `any`. */
const PACKAGE_SOURCE = `export function direct(i, target) { return i.encodeInto.bind(i)('hi', target) }
export function stored(i, target) { const o = {}; o.write = i.encodeInto.bind(i); return o.write('hi', target) }
export function guarded(i, target) { const o = {}; i.encodeInto && (o.write = i.encodeInto.bind(i)); return o.write('hi', target) }
export function oneBound(i) { const write = i.encodeInto.bind(i, 'abc'); return write(new Uint8Array(8)) }
`;

/** Compiles `entry` with `localpkg` as static npm code under the flags a
 * package build uses (no Node islands, static-only tier), so a refusal inside
 * the package is an error instead of an island fallback. */
interface PackageCompile {
  /** The compiled program's IR, absent when the compile refused. */
  module?: unknown;
  /** `SC####: message` for every diagnostic the compile reported. */
  diagnostics: string[];
}

async function compilePackage(pkgSource: string, entrySource: string): Promise<PackageCompile> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-text-codecs-ir-"));
  try {
    await mkdir(join(dir, "node_modules/localpkg"), { recursive: true });
    await writeFile(
      join(dir, "node_modules/localpkg/package.json"),
      JSON.stringify({ name: "localpkg", version: "1.0.0", type: "module", main: "index.js" }),
    );
    await writeFile(join(dir, "node_modules/localpkg/index.js"), pkgSource);
    const entry = join(dir, "main.mjs");
    await writeFile(entry, entrySource);
    const outPath = join(dir, "main.ir.json");
    const result = await compile(entry, {
      outDir: dir,
      outPath,
      outputKind: "ir",
      npmStatic: ["localpkg"],
      nodeIslands: { mode: "off" },
      tier: "static-only",
    });
    if (!result.ok)
      return { diagnostics: result.diagnostics.map((d) => `${d.code}: ${d.message}`) };
    return {
      module: deserializeModule(await readFile(outPath, "utf8")),
      diagnostics: [],
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function collectNodes(
  root: unknown,
  pred: (node: Record<string, unknown>) => boolean,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node === null || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (pred(record)) out.push(record);
    for (const value of Object.values(record)) visit(value);
  };
  visit(root);
  return out;
}

const encodeIntoEntryCall = (node: Record<string, unknown>): boolean =>
  node["kind"] === "libCall" && node["fn"] === "text.encodeIntoStr";

test("a bound encodeInto in an unchecked package lowers to the typed entry", async () => {
  const result = await compilePackage(
    PACKAGE_SOURCE,
    `import { direct, oneBound } from 'localpkg'
console.log(direct(new TextEncoder(), new Uint8Array(8)))
console.log(oneBound(new TextEncoder()))
`,
  );
  expect(result.diagnostics).toEqual([]);
  const entries = collectNodes(result.module, encodeIntoEntryCall);
  // The full form and the partially applied one, each reaching the typed
  // encodeInto entry; the runtime's `{ read, written }` record comes back.
  expect(entries).toHaveLength(2);
  for (const entry of entries) expect(entry["type"]).toMatchObject({ kind: "record" });
});

test("a bound encodeInto stored through a property still lowers to the typed entry", async () => {
  const result = await compilePackage(
    PACKAGE_SOURCE,
    `import { stored, guarded } from 'localpkg'
console.log(stored(new TextEncoder(), new Uint8Array(8)))
console.log(guarded(new TextEncoder(), new Uint8Array(8)))
`,
  );
  expect(result.diagnostics).toEqual([]);
  // Both bind sites are covered by one lifted helper, reached from each site.
  const entries = collectNodes(result.module, encodeIntoEntryCall);
  expect(entries).toHaveLength(1);
  const boundRefs = collectNodes(
    result.module,
    (node) =>
      node["kind"] === "closure" && String(node["fnName"]).startsWith("%text.encodeInto.bind"),
  );
  expect(boundRefs).toHaveLength(2);
});

/** The `&&` guards whose left operand answers a constant true, unwrapping the
 * dyn conversion a method read's declared type puts around it. */
function truthyGuards(module: unknown): Record<string, unknown>[] {
  const unwrap = (node: unknown): Record<string, unknown> | null => {
    if (node === null || typeof node !== "object") return null;
    const record = node as Record<string, unknown>;
    return record["kind"] === "dynFrom" ? (record["value"] as Record<string, unknown>) : record;
  };
  const constantTrue = (node: unknown): boolean => {
    const expr = unwrap(node);
    if (expr === null) return false;
    const result = expr["kind"] === "seqExpr" ? (expr["result"] as Record<string, unknown>) : expr;
    return result["kind"] === "boolLit" && result["value"] === true;
  };
  return collectNodes(module, (node) => node["kind"] === "logical" && constantTrue(node["left"]));
}

test("the encodeInto guard in the reported fixture answers true and installs the closure", async () => {
  // The exact program from #5705: the guard read must not answer undefined,
  // or the closure is never installed and the call throws at run time.
  const result = await compilePackage(
    `export function encodeWith(i, target) {
    const o = {}
    i.encodeInto && (o.encodeUtf8Into = i.encodeInto.bind(i))
    return o.encodeUtf8Into('hi', target)
}
`,
    `import { encodeWith } from 'localpkg'
console.log(encodeWith(new TextEncoder(), new Uint8Array(8)))
`,
  );
  expect(result.diagnostics).toEqual([]);
  expect(truthyGuards(result.module)).toHaveLength(1);
  expect(collectNodes(result.module, encodeIntoEntryCall)).toHaveLength(1);
  expect(
    collectNodes(
      result.module,
      (node) =>
        node["kind"] === "closure" && String(node["fnName"]).startsWith("%text.encodeInto.bind"),
    ),
  ).toHaveLength(1);
});

test("binding encodeInto to a value that is not a TextEncoder is still refused", async () => {
  const result = await compilePackage(
    `export function foreign(i) { return i.encodeInto.bind({}) }
`,
    `import { foreign } from 'localpkg'
console.log(foreign(new TextEncoder()))
`,
  );
  expect(result.diagnostics.join("\n")).toContain(
    "TextEncoder.encodeInto.bind whose this value is not a TextEncoder",
  );
});
