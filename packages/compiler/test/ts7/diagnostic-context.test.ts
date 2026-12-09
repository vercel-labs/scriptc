import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { Ts7Api } from "../../src/frontend/ts7/rpc-api.js";
import type { Ts7FileSystem } from "../../src/frontend/ts7/rpc-filesystem.js";

const tempRoot = process.platform === "win32" ? tmpdir() : "/tmp";
const fallback: Ts7FileSystem = {
  readFile: () => undefined,
  fileExists: () => undefined,
  directoryExists: () => undefined,
  realpath: () => undefined,
  getAccessibleEntries: () => undefined,
};
const protocolPath = (path: string) => path.replaceAll("\\", "/");

test("a large diagnostic reply omits source context", () => {
  const dir = mkdtempSync(join(tempRoot, "scriptc-ts7-diagnostic-context-"));
  const config = protocolPath(join(dir, "tsconfig.json"));
  const file = protocolPath(join(dir, "main.ts"));
  const source = `export const answer: number = "wrong"; /* ${"x".repeat(16 * 1024)} */\n`;
  writeFileSync(file, source);
  writeFileSync(
    config,
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, types: [] },
      files: [file],
    }),
  );
  // This case is the tsc-ts checker's: the answer carries the source line as
  // formatting context unless the request turns context off.
  const checker = process.env["SCRIPTC_CHECKER"];
  let api: Ts7Api;
  process.env["SCRIPTC_CHECKER"] = "tsc-ts";
  try {
    api = new Ts7Api({ cwd: dir, fs: fallback, collectTiming: true });
  } finally {
    if (checker === undefined) delete process.env["SCRIPTC_CHECKER"];
    else process.env["SCRIPTC_CHECKER"] = checker;
  }
  try {
    const snapshot = api.updateSnapshot({ openProjects: [config] });
    const program = snapshot.getProject(config)!.program;
    const diagnostics = program.getSemanticDiagnostics(file);
    const start = source.indexOf("answer");
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      fileName: file,
      pos: start,
      end: start + "answer".length,
      code: 2322,
      text: "Type 'string' is not assignable to type 'number'.",
    });
    // The answer keeps the diagnostic and leaves the 16 KiB source line out.
    const request = [...api.getTimingInfo().recentRequests]
      .reverse()
      .find((sample) => sample.method === "getSemanticDiagnostics");
    expect(request).toBeDefined();
    expect(request!.bytesReceived).toBeGreaterThan(0);
    expect(request!.bytesReceived).toBeLessThan(4 * 1024);
  } finally {
    api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
