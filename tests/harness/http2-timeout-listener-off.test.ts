/* The h2 server/session/stream 'timeout' registries live in the h2 server
 * context and the session/stream handles, not in the net server's own
 * listener list. off/removeListener must reach the list on() filled: this
 * test fires a server-level timeout after the listener was removed (Node
 * never calls it; the net-list removal left it registered and it ran), and
 * checks the session/stream forms lower and run. The programs need
 * @types/node (off is inherited from EventEmitter), which the fixture's
 * tsconfig selects. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const root = join(import.meta.dirname, "../..");
const sanitize = process.env["SCRIPTC_SAN"] === "1";

async function runProgram(name: string): Promise<{ node: string; native: string }> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-h2-timeout-off-"));
  try {
    const entry = join(root, "tests/fixtures/http2-timeout-off", name);
    const built = await compile(entry, {
      backend: "llvm",
      sanitize,
      optimization: "dev",
      outDir: dir,
      outPath: join(dir, "program"),
    });
    if (!built.ok)
      throw new Error(built.diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    const native = await execFileAsync(built.binaryPath, [], { encoding: "utf8", timeout: 60_000 });
    const node = await execFileAsync(process.execPath, ["--no-warnings", entry], {
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(native.stderr).toBe("");
    expect(node.stderr).toBe("");
    return { node: node.stdout, native: native.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("server.off('timeout') removes the h2 server-level timeout listener", async () => {
  const { node, native } = await runProgram("server-off.ts");
  expect(native).toBe(node);
  expect(node).toBe("fired=0\n");
});

test("session/stream off('timeout') lower to their own timeout lists", async () => {
  const { node, native } = await runProgram("session-stream-off.ts");
  expect(native).toBe(node);
  expect(node).toBe("removed=2\n");
});
