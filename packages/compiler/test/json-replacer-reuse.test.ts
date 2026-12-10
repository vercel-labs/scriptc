/* A `JSON.stringify` replacer that may be a function keeps every boxed
 * class's toJSON hook. The demand is read from the module's current IR, so a
 * reused unit whose functions an incremental build does not lower still
 * contributes: removing another unit's replacer call must not drop the hook
 * for the classes the reused unit introduces. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { compile } from "../src/index.js";

const VARIABLES = [
  "SCRIPTC_CACHE_DIR",
  "SCRIPTC_INCR_LOWERING",
  "SCRIPTC_INCR_VERIFY",
  "SCRIPTC_LOWER_JOURNAL_DUMP",
  "SCRIPTC_UNIT_CHANGED_DUMP",
];

afterEach(() => {
  for (const name of VARIABLES) delete process.env[name];
});

const FILES: Record<string, string> = {
  "secret.ts": [
    "export class Secret {",
    "  get toJSON(): () => { secret: string } {",
    '    return () => ({ secret: "[redacted]" });',
    "  }",
    "}",
    "",
  ].join("\n"),
  "first.ts": [
    'import { Secret } from "./secret.js";',
    "export function first(): string {",
    "  const replacer = (_key: string, value: unknown): unknown =>",
    "    value === 1 ? { inner: new Secret() } : value;",
    "  return JSON.stringify({ a: 1 }, replacer);",
    "}",
    "",
  ].join("\n"),
  "second.ts": [
    'import { Secret } from "./secret.js";',
    "export function second(): string {",
    "  const replacer = (_key: string, value: unknown): unknown =>",
    "    value === 2 ? { inner: new Secret() } : value;",
    "  return JSON.stringify({ b: 2 }, replacer);",
    "}",
    "",
  ].join("\n"),
  "main.ts": [
    'import { first } from "./first.js";',
    'import { second } from "./second.js";',
    "console.log(first(), second());",
    "",
  ].join("\n"),
};

/** One build of `main.ts`; the dump directories name the run so the reuse
 * records of each can be read. */
async function build(
  dir: string,
  label: string,
  reuse: boolean,
): Promise<{ ir: string; applied: string[] }> {
  for (const name of VARIABLES) delete process.env[name];
  const dump = join(dir, label);
  if (reuse) {
    process.env["SCRIPTC_CACHE_DIR"] = join(dir, "cache");
    process.env["SCRIPTC_INCR_LOWERING"] = "1";
    process.env["SCRIPTC_LOWER_JOURNAL_DUMP"] = dump;
    process.env["SCRIPTC_UNIT_CHANGED_DUMP"] = join(dir, `${label}.changed.json`);
  }
  const outPath = join(dir, `${label}.ir.json`);
  const result = await compile(join(dir, "main.ts"), {
    outDir: join(dir, "out"),
    outPath,
    outputKind: "ir",
  });
  expect(result.ok, result.ok ? "" : result.diagnostics.map((d) => d.code).join(",")).toBe(true);
  const applied: string[] = [];
  if (reuse) {
    for (const line of (await readFile(join(dump, "records.jsonl"), "utf8"))
      .trimEnd()
      .split("\n")) {
      const record = JSON.parse(line) as { name: string; applied?: boolean };
      if (record.applied === true) applied.push(record.name);
    }
  }
  return { ir: await readFile(outPath, "utf8"), applied };
}

test("removing one replacer call keeps a reused unit's introduced class hook", async () => {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-json-replacer-reuse-"));
  try {
    for (const [name, text] of Object.entries(FILES)) await writeFile(join(dir, name), text);
    // A build whose tables the cache lacks records none; the next records
    // every unit.
    await build(dir, "warm", true);
    const recorded = await build(dir, "record", true);
    expect(recorded.ir).toContain("Secret:get:toJSON");
    // Remove the program's first reachable replacer call: `first.ts`
    // lowers, `second.ts`/`secret.ts` may still lower against the new
    // tables.
    const first = await readFile(join(dir, "first.ts"), "utf8");
    await writeFile(
      join(dir, "first.ts"),
      first.replace("JSON.stringify({ a: 1 }, replacer)", "JSON.stringify({ a: 1 })"),
    );
    await build(dir, "after-edit", true);
    // The next build is unchanged: every unit applies, so the unit holding
    // the program's remaining replacer call is never lowered again.
    const reused = await build(dir, "reused", true);
    expect(reused.applied.some((unit) => unit.endsWith(".second"))).toBe(true);
    // The hook that unit's class needs survives, exactly as a fresh build
    // of the same program gives it.
    expect(reused.ir).toContain("Secret:get:toJSON");
    const fresh = await build(dir, "fresh", false);
    expect(reused.ir).toBe(fresh.ir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 300_000);
