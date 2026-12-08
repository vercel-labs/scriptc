/* WebAssembly memory growth while JavaScript holds views of the buffer —
 * scriptc-only.
 *
 * A non-shared memory detaches the previous ArrayBuffer when it grows:
 * byteLength and the old views read as empty, constructing a view over the
 * old buffer throws, and memory.buffer is a new buffer. These pins check
 * that from JavaScript and from the guest, including a memory that starts
 * with no pages (whose first buffer is already zero-length and must still
 * detach).
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const cacheDir = join(repoRoot, "node_modules/.cache/scriptc-tests");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

// (module
//   (memory (export "memory") 1 64)
//   (func (export "grow") (param i32) (result i32) (memory.grow (local.get 0)))
//   (func (export "poke") (param i32 i32) (i32.store8 (local.get 0) (local.get 1)))
//   (func (export "peek") (param i32) (result i32) (i32.load8_u (local.get 0))))
const growthModule =
  "AGFzbQEAAAABCwJgAX8Bf2ACf38AAwQDAAEABQQBAQFABx8EBm1lbW9yeQIABGdyb3cAAARwb2tlAAEEcGVlawACChoDBgAgAEAACwkAIAAgAToAAAsHACAALQAACw==";

async function run(name: string, source: string): Promise<string> {
  const key = createHash("sha256")
    .update(source)
    .update(sanitize ? "san" : "plain")
    .digest("hex")
    .slice(0, 16);
  const outDir = join(cacheDir, `wasm-growth-${key}`);
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, `${name}.mjs`);
  writeFileSync(file, source);
  const result = await compile(file, {
    outPath: join(outDir, name),
    outDir,
    sanitize,
    backend: "llvm",
  });
  if (!result.ok) {
    throw new Error(
      "program failed to compile:\n" +
        result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"),
    );
  }
  const { stdout } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  return stdout;
}

describe(`WebAssembly memory growth with live views${sanitize ? " (sanitized)" : ""}`, () => {
  test("Memory.prototype.grow detaches earlier views of the memory", async () => {
    const out = await run(
      "js-growth",
      `const bytes = Buffer.from("${growthModule}", "base64");
const { memory } = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
const view = new Uint8Array(memory.buffer);
view[0] = 7;
for (let i = 0; i < 40; i++) memory.grow(1);
console.log(view.length, view.buffer.byteLength);
const now = new Uint8Array(memory.buffer);
now[2] = 11;
console.log(now.length, now[0], now[2]);
try {
  view.set([9], 1);
  console.log("set ok");
} catch (e) {
  console.log(\`\${e.name}: \${e.message}\`);
}
`,
    );
    expect(out).toBe(
      "0 0\n2686976 7 11\nTypeError: Cannot perform %TypedArray%.prototype.set on a detached ArrayBuffer\n",
    );
  }, 180_000);

  test("memory.grow in the guest detaches earlier views of the memory", async () => {
    const out = await run(
      "guest-growth",
      `const bytes = Buffer.from("${growthModule}", "base64");
const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes));
const view = new Uint8Array(exports.memory.buffer);
view[0] = 7;
let pages = 0;
for (let i = 0; i < 40; i++) pages = exports.grow(1);
const now = new Uint8Array(exports.memory.buffer);
now[1] = 9;
exports.poke(2, 11);
console.log(pages, view.length, now.length, exports.peek(0), exports.peek(1), exports.peek(2));
try {
  view.set([1], 1);
  console.log("set ok");
} catch (e) {
  console.log(\`\${e.name}: \${e.message}\`);
}
`,
    );
    expect(out).toBe(
      "40 0 2686976 7 9 11\nTypeError: Cannot perform %TypedArray%.prototype.set on a detached ArrayBuffer\n",
    );
  }, 180_000);

  test("growth detaches a memory that started with no pages", async () => {
    // (module (memory (export "memory") 0 1) (func (export "grow")
    //   (param i32) (result i32) (memory.grow (local.get 0))))
    const zeroPageModule =
      "AGFzbQEAAAABCwJgAX8Bf2ACf38AAwQDAAEABQQBAQBABx8EBm1lbW9yeQIABGdyb3cAAARwb2tlAAEEcGVlawACChoDBgAgAEAACwkAIAAgAToAAAsHACAALQAACw==";
    const out = await run(
      "zero-page-growth",
      `const bytes = Buffer.from("${zeroPageModule}", "base64");
const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes));
const old = exports.memory.buffer;
const view = new Uint8Array(old);
console.log(old.byteLength, view.length);
exports.grow(1);
console.log(old.byteLength, old.detached);
try {
  new Uint8Array(old);
  console.log("construct ok");
} catch (e) {
  console.log(\`\${e.name}: \${e.message}\`);
}
console.log(exports.memory.buffer.byteLength);
`,
    );
    expect(out).toBe(
      "0 0\n0 true\nTypeError: Cannot perform Construct on a detached ArrayBuffer\n65536\n",
    );
  }, 180_000);
});
