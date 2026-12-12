import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);

// Node's `on` is the member an override replaces, and `once` registers
// through `this.on`. Through an `any`-typed receiver the compiled form takes
// the checked-dynamic any-name lane, which registers directly and would skip
// the override; these programs BUILD and the registration throws the runtime
// refusal instead of silently bypassing it.
async function run(source: string): Promise<string> {
  const outDir = mkdtempSync(join(tmpdir(), "scriptc-ee-on-override-dynamic-"));
  const entry = join(outDir, "main.ts");
  writeFileSync(entry, source);
  const result = await compile(entry, {
    backend: "llvm",
    sanitize: process.env["SCRIPTC_SAN"] === "1",
    outDir,
    outPath: join(outDir, "program"),
  });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return "";
  const { stdout } = await execFileAsync(result.binaryPath, [], { encoding: "utf8" });
  return stdout;
}

test("checked-dynamic on/once registrations do not bypass an on override", async () => {
  const stdout = await run(`
import { EventEmitter } from "node:events";
class Forwarder extends EventEmitter {
  registrations = 0;
  on(event: string, listener: () => void): this {
    this.registrations++;
    return super.on(event, listener);
  }
}
function registerOnce(target: any, event: string, listener: () => void): void {
  target.once(event, listener);
}
function registerOn(target: any, event: string, listener: () => void): void {
  target.on(event, listener);
}
const f = new Forwarder();
try {
  registerOnce(f, "x", () => console.log("once fired"));
  console.log("once registered", f.registrations);
} catch (error) {
  console.log("once threw", (error as Error).message, (error as { code?: string }).code);
}
try {
  registerOn(f, "y", () => console.log("on fired"));
  console.log("on registered", f.registrations);
} catch (error) {
  console.log("on threw", (error as Error).message, (error as { code?: string }).code);
}
`);
  expect(stdout.split("\n")).toEqual([
    "once threw calling 'once' on a value whose class overrides on through an untyped value is not supported yet SC2020",
    "on threw calling 'on' on a value whose class overrides on through an untyped value is not supported yet SC2020",
    "",
  ]);
});
