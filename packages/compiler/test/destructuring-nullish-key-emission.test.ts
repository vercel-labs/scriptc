// A quoted destructuring key holding an embedded NUL (`{ "a\u0000b": x } = null`)
// keeps every byte in V8's nullish TypeError: Node names the property
// 'a\0b', so the first property reaches the runtime message builder as a
// length-prefixed ScrStr (an immortal interned literal), never a
// NUL-terminated C string that would stop at the NUL.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile, deserializeModule } from "../src/index.js";

const KEY = "a\u0000b";

type DestrCheck = { kind: "dynDestrCheck"; spelling: string; firstProp?: string };

/** Every `dynDestrCheck` node of the module, in body order. */
function destrChecks(node: unknown, out: DestrCheck[] = []): DestrCheck[] {
  if (Array.isArray(node)) {
    for (const item of node) destrChecks(item, out);
    return out;
  }
  if (node === null || typeof node !== "object") return out;
  const record = node as Record<string, unknown>;
  if (record["kind"] === "dynDestrCheck") out.push(record as unknown as DestrCheck);
  for (const value of Object.values(record)) destrChecks(value, out);
  return out;
}

async function compileTo(
  source: string,
  fileName: "main.ts" | "main.js",
  outputKind: "ir" | "llvm",
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "scriptc-destr-nul-key-"));
  try {
    const entry = join(dir, fileName);
    const outPath = join(dir, outputKind === "ir" ? "main.ir.json" : "main.ll");
    await writeFile(entry, source);
    const result = await compile(entry, { outDir: dir, outPath, outputKind });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    return await readFile(outPath, "utf8");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a quoted destructuring key holding a NUL keeps every byte in the IR", async () => {
  const ir = await compileTo(
    ['const { "a\\u0000b": x } = null;', "let y;", '({ "a\\u0000b": y } = (() => null)());'].join(
      "\n",
    ),
    "main.js",
    "ir",
  );
  const checks = destrChecks(deserializeModule(ir));
  expect(checks).toHaveLength(2);
  for (const check of checks) {
    expect(check.firstProp).toBe(KEY);
  }
  expect(checks.map((check) => check.spelling)).toEqual(["null", "(intermediate value)(...)"]);
});

test("the first property reaches the destructuring message as a length-prefixed string", async () => {
  const llvm = await compileTo(
    ['const { "a\\u0000b": x } = null;', "console.log(x);"].join("\n"),
    "main.js",
    "llvm",
  );
  // The helper is handed an interned ScrStr literal, not a C string.
  const call =
    /call void @sc_dyn_destr_check\(ptr %[\w.]+, ptr @sc_cs_\w+, ptr (@sc_lit_\w+)\)/.exec(llvm);
  expect(call).not.toBeNull();
  const literal = call![1]!;
  // That literal holds the whole key: three bytes, NUL included.
  const constant = new RegExp(
    `^${literal} = internal global \\{[^}]*\\} \\{[^}]*i64 ${Buffer.byteLength(KEY)},[^}]*c"a\\\\00b\\\\00" \\}$`,
    "m",
  ).exec(llvm);
  expect(constant).not.toBeNull();
  // The message builder appends it by length, so it does not stop at the NUL.
  expect(llvm).toContain("call void @scr_jb_put_str(ptr %ddb, ptr %firstProp)");
  // No C-string constant carries the truncated key.
  expect(llvm).not.toContain('c"a\\00\\00"');
});
