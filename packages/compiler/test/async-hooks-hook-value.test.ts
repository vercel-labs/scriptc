import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

interface LoweredCall {
  fn: string;
  type: unknown;
  args: { type: unknown }[];
}

/** The ah libCalls of one entry file's lowered module. */
async function hookCalls(source: string, file: string): Promise<LoweredCall[]> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-async-hooks-"));
  try {
    const entry = join(dir, file);
    const outPath = join(dir, "main.ir.json");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind: "ir" });
    if (!result.ok)
      throw new Error(result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const ir = JSON.parse(await readFile(outPath, "utf8")) as unknown;
    const calls: LoweredCall[] = [];
    const walk = (value: unknown): void => {
      if (value === null || typeof value !== "object") return;
      if (Array.isArray(value)) {
        for (const item of value) walk(item);
        return;
      }
      const node = value as Record<string, unknown>;
      if (node["kind"] === "libCall" && String(node["fn"]).startsWith("ah.")) {
        calls.push(node as unknown as LoweredCall);
      }
      for (const key of Object.keys(node)) walk(node[key]);
    };
    walk(ir);
    return calls;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const dyn = { kind: "dyn" };

test("an AsyncHook is a checked-dynamic value whose enable/disable ride the dyn slots", async () => {
  const calls = await hookCalls(
    `const { createHook } = require('async_hooks');
const callbacks = { init() {} };
const hook = createHook(callbacks);
hook.enable();
hook.disable();
const inline = createHook({ before() {} });
inline.enable();
inline.disable();
`,
    "main.cjs",
  );
  const fns = new Set(calls.map((call) => call.fn));
  expect(fns).toContain("ah.createHook");
  expect(fns).toContain("ah.createHookParts");
  expect(fns).toContain("ah.enable");
  expect(fns).toContain("ah.disable");
  // The hook crosses as a checked-dynamic value in both directions: the
  // callbacks it keeps already do, and the value the program holds does.
  for (const call of calls) {
    expect(call.type, call.fn).toEqual(dyn);
    for (const arg of call.args) expect(arg.type, call.fn).toEqual(dyn);
  }
});
