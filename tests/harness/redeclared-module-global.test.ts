/* A `@ts-nocheck` module can spell one name twice (`var x = host.x;` then
 * `let x = 0;`), which Node refuses at parse but a generated wrapper uses
 * to seed a page's state. Both declarations must share one module global, so
 * a checked-dynamic seed and a static default cannot retype the same slot
 * under the assignment already lowered. */
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a name declared twice shares one checked-dynamic module global", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-redeclared-global-"));
  scratch.push(dir);
  writeFileSync(
    join(dir, "main.ts"),
    `// @ts-nocheck
const host: any = {};
var running = host.running;
let x = 0, running = 1;
function tick(): void {
  if (running === 0) return;
  x = (x + 1) % 10;
}
const stop = (): void => {
  running = 0;
};
tick();
stop();
host.x = x;
host.running = running;
console.log("state", host.x, host.running, x, running);
`,
  );
  const result = await compile(join(dir, "main.ts"), {
    outPath: join(dir, "program"),
    outDir: dir,
    sanitize,
  });
  expect(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return;
  const { stdout } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  expect(stdout.trim()).toBe("state 1 0 1 0");
}, 300_000);
