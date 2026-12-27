/* A generic class whose field type reaches a conditional type through
 * `ReturnType<typeof setTimeout>` keys its instantiations by the checker type
 * of each literal-sensitive parameter, not only by the mapped IR type. The
 * `new` site supplies every type argument; a `this` inside the constructor or
 * a method supplies the instantiation's own bindings. Both must name the SAME
 * instantiated class — the self-reference lost the checker key of a partially
 * bound argument list and registered a second class of the same arguments,
 * which then mismatched at every `this` (#4962).
 * The behavioral differential is tests/corpus/generic-class-optional-timer-map.ts. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const repoRoot = join(import.meta.dirname, "../..");
const outDir = join(repoRoot, "node_modules/.cache/scriptc-tests/generic-class-optional-timer-map");

/** The lowered IR for `source`, which must compile. */
async function emittedIr(name: string, source: string): Promise<string> {
  const dir = join(outDir, name);
  mkdirSync(dir, { recursive: true });
  const entry = join(dir, "main.ts");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    outputKind: "ir",
    outDir: dir,
    outPath: join(dir, "main.ir"),
  });
  if (!result.ok)
    throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
  return readFileSync(result.artifact.path, "utf8");
}

/** The instantiated class names in `ir` whose family is `family`. */
function instancesOf(ir: string, family: string): Set<string> {
  return new Set(ir.match(new RegExp(`${family}%[0-9a-f]+`, "g")) ?? []);
}

test(
  "the issue #4962 program lowers one instantiated class for `this`",
  { timeout: 300_000 },
  async () => {
    const ir = await emittedIr(
      "issue",
      `type Entry<T> = { value: T; timer?: ReturnType<typeof setTimeout> }
class TimedEntries<K, V> {
  private readonly entries = new Map<K, Entry<V>>()
  private readonly ttl: number
  constructor(ttl: number) { this.ttl = ttl }
  getTtl(): number { return this.ttl }
}
console.log(new TimedEntries<string, number>(42).getTtl())
`,
    );
    expect([...instancesOf(ir, "TimedEntries")]).toHaveLength(1);
  },
);

test(
  "a timer map field keeps one instantiated class across its methods",
  { timeout: 300_000 },
  async () => {
    const source = readFileSync(
      join(repoRoot, "tests/corpus/generic-class-optional-timer-map.ts"),
      "utf8",
    );
    const ir = await emittedIr("corpus", source);
    expect([...instancesOf(ir, "TimedEntries")]).toHaveLength(1);
  },
);
