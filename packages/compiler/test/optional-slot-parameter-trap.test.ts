/* A bivariant method-typed optional slot may be called with its argument
 * missing: a non-optional function literal stored there reads an undefined
 * parameter. Node throws the ordinary member-read TypeError, and the
 * program catches it. The checked entry or the runtime-optional read must
 * throw CATCHABLY; a trusted narrowing that reaches the native trap and
 * aborts the process is the regression this pins. Node's message text and
 * scriptc's checked-conversion message differ, so only exit status and the
 * catch/survival lines are compared. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { compile } from "../src/index.js";

async function run(source: string): Promise<ReturnType<typeof spawnSync>> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-optional-slot-trap-"));
  try {
    const entry = join(dir, "main.ts");
    writeFileSync(entry, source);
    const built = await compile(entry, {
      outDir: dir,
      outPath: join(dir, "program"),
      sanitize: process.env["SCRIPTC_SAN"] === "1",
    });
    if (!built.ok) throw new Error(built.diagnostics.map((d) => d.message).join("\n"));
    return spawnSync(built.binaryPath, [], { timeout: 30_000 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test.skipIf(process.platform === "win32")(
  "an undefined object parameter read through a bivariant optional slot throws catchably",
  async () => {
    const result = await run(`
interface H {
  handle?(req?: { id: string }): string;
}
const impl: H = {
  handle(req: { id: string }) {
    return req.id;
  },
};
try {
  console.log(impl.handle!());
  console.log("unreachable");
} catch (error) {
  console.log("caught", (error as Error).name);
}
console.log("survived");
`);
    // A native trap aborts: signal set, no status, no stdout. The catchable
    // conversion exits 0 and runs the catch.
    expect(result.signal).toBeNull();
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout.toString()).toBe("caught TypeError\nsurvived\n");
  },
);
