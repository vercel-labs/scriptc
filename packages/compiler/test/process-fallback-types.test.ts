import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { compile } from "../src/index.js";

const scratch = mkdtempSync(join(tmpdir(), "scriptc-process-fallback-types-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function diagnostics(entry: string) {
  return compile(entry, {
    outDir: scratch,
    outPath: join(scratch, "main.ir.json"),
    outputKind: "ir",
  }).then((result) => (result.ok ? [] : result.diagnostics.map((d) => `${d.code}: ${d.message}`)));
}

test("bundled declarations accept Node's signal names and listener shapes", async () => {
  const entry = join(scratch, "signals.ts");
  writeFileSync(
    entry,
    [
      'const named: NodeJS.Signals = "SIGHUP";',
      "process.on(named, () => {});",
      'process.on("SIGHUP", () => {});',
      'process.on("SIGWINCH", (name: string, number: number) => console.log(name, number));',
      'process.on("SIGUSR2", () => {});',
      'process.once("SIGCHLD", () => {});',
      'process.off("SIGHUP", () => {});',
      'process.removeListener("SIGWINCH", () => {});',
      "",
    ].join("\n"),
  );
  expect(await diagnostics(entry)).toEqual([]);
});

test("bundled declarations accept the uncaughtException shapes @types/node accepts", async () => {
  const entry = join(scratch, "uncaught.ts");
  writeFileSync(
    entry,
    [
      'process.on("uncaughtException", (err: unknown, origin: "uncaughtException" | "unhandledRejection") => console.log(typeof err, origin));',
      'const onError = (err: Error, origin: "uncaughtException" | "unhandledRejection"): void => console.log(err.message, origin);',
      'process.on("uncaughtException", onError);',
      'process.off("uncaughtException", onError);',
      'process.removeListener("uncaughtException", onError);',
      'process.once("uncaughtExceptionMonitor", (err: Error, origin: "uncaughtException" | "unhandledRejection") => console.log(err.message, origin));',
      "",
    ].join("\n"),
  );
  expect(await diagnostics(entry)).toEqual([]);
});

test("bundled declarations accept stdin off/removeListener and string data listeners", async () => {
  const entry = join(scratch, "stdin.ts");
  writeFileSync(
    entry,
    [
      'process.stdin.setEncoding("utf8");',
      "const onData = (chunk: string): void => {",
      "  process.stdout.write(chunk);",
      '  process.stdin.off("data", onData);',
      "};",
      'const onEnd = (): void => console.log("end");',
      'process.stdin.on("data", onData);',
      'process.stdin.on("end", onEnd);',
      'process.stdin.removeListener("end", onEnd);',
      "",
    ].join("\n"),
  );
  expect(await diagnostics(entry)).toEqual([]);
});
