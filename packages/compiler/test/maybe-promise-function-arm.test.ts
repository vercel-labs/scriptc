import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";
import { funcOf, F64, STRING, UNDEFINED_T } from "../src/ir/ir.js";
import type { IrType } from "../src/ir/ir.js";
import { UnionRegistry, withUndefinedArm } from "../src/frontend/type-mapper.js";

/** Compiles `source` to IR in a scratch package. */
async function compileSource(source: string) {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-maybe-promise-fn-"));
  try {
    const entry = join(directory, "main.ts");
    writeFileSync(entry, source);
    writeFileSync(join(directory, "package.json"), `{ "name": "held", "type": "module" }\n`);
    return await compile(entry, {
      outDir: directory,
      outPath: join(directory, "program.ir"),
      outputKind: "ir",
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function messages(result: Awaited<ReturnType<typeof compileSource>>): string[] {
  return result.ok ? [] : result.diagnostics.map((d) => `${d.code}: ${d.message}`);
}

// `T | Promise<T>` with T bound to a FUNCTION type is the maybe-promise union
// whose non-promise arm is a callable: the union tag tells the arms apart and
// `await` answers the callback itself, so the promise's own payload is the one
// function arm the union admits (issue #5480).
test("a function payload beside its promise compiles", async () => {
  const result = await compileSource(
    `interface Codec<T> { deserialize(): T | Promise<T> }
class Key<T> {
  readonly codec?: Codec<T>;
  constructor(codec?: Codec<T>) { this.codec = codec; }
}
const key = new Key<() => string>({ deserialize() { return () => "ok"; } });
const read = await key.codec!.deserialize();
console.log(read());
`,
  );
  expect(messages(result)).toEqual([]);
});

test("a function payload that itself returns a promise compiles", async () => {
  const result = await compileSource(
    `interface Codec<T> { deserialize(): T | Promise<T> }
class Key<T> {
  readonly codec?: Codec<T>;
  constructor(codec?: Codec<T>) { this.codec = codec; }
}
const absent = new Key<() => Promise<void>>();
console.log(absent.codec === undefined);
`,
  );
  expect(messages(result)).toEqual([]);
});

test("a callable that is not the promise's payload stays refused", async () => {
  const result = await compileSource(
    `class Wrapper<T, U> {
  readonly value?: T | Promise<U>;
  constructor(value?: T | Promise<U>) { this.value = value; }
}
const direct = new Wrapper<() => number, number>(() => 1);
console.log(typeof direct.value);
`,
  );
  expect(result.ok).toBe(false);
  expect(messages(result).some((m) => m.startsWith("SC2009:"))).toBe(true);
});

// The IR-side arm rule withUnitArm shares with the mapper: `T | Promise<T>`
// over a function type takes a unit arm, a function that is not the promise's
// payload does not.
test("a unit arm joins a function payload beside its promise", () => {
  const unions = new UnionRegistry();
  const callback = funcOf([], STRING);
  const maybePromise = (inner: IrType): IrType => ({
    kind: "union",
    unionId: unions.intern([callback, { kind: "promise", inner }]),
  });

  const armed = withUndefinedArm(maybePromise(callback), unions);
  expect(armed?.kind).toBe("union");
  expect(unions.get(armed!.kind === "union" ? armed.unionId : "")?.arms).toEqual(
    expect.arrayContaining([callback, UNDEFINED_T]),
  );

  expect(withUndefinedArm(maybePromise(F64), unions)).toBeNull();
});
