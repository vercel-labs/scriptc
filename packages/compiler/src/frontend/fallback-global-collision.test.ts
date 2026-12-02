import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkPreflight, loadProgram } from "./program-node.js";

function project(source: string): { directory: string; file: string } {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-web-socket-"));
  const file = join(directory, "entry.ts");
  writeFileSync(file, source);
  return { directory, file };
}

// The global WebSocket client is a supplement of its own (scriptc-web-socket.d.ts)
// and stands down when the program declares WebSocket itself. A Native SDK app
// re-declares the DOM classes its runtime implements; its declaration is the
// program's, and it never meets a second `var` of a different type (TS2403).
test("a program that declares WebSocket itself compiles", () => {
  const { directory, file } = project(
    [
      "class WebSocket$impl {",
      "  static readonly CONNECTING = 0",
      "  constructor(url: string, protocols?: any) {}",
      "}",
      "declare global {",
      "  interface WebSocket extends WebSocket$impl {}",
      "  var WebSocket: typeof WebSocket$impl",
      "}",
      "export {}",
      'console.log("ok")',
      "",
    ].join("\n"),
  );
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

// A program that names WebSocket without declaring it gets the bundled
// declaration, as before.
test("a program that uses WebSocket gets the bundled declaration", () => {
  const { directory, file } = project(
    'const ws = new WebSocket("wss://example.com")\nconsole.log(ws.readyState)\n',
  );
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

// Only a global value binding stands the supplement down. A comment that
// mentions the declaration, a module-scoped top-level `var` and a
// function-local `var` all leave the bundled global in place.
test("a comment mentioning var WebSocket keeps the bundled global", () => {
  const { directory, file } = project(
    '// the app never declares `var WebSocket` itself\nconst ws = new WebSocket("wss://example.com")\nconsole.log(ws.readyState)\n',
  );
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a function-local var WebSocket keeps the bundled global", () => {
  const { directory, file } = project(
    [
      "export function local(): number {",
      "  var WebSocket = 1",
      "  return WebSocket",
      "}",
      'const ws = new WebSocket("wss://example.com")',
      "console.log(local(), ws.readyState)",
      "",
    ].join("\n"),
  );
  const load = loadProgram(file);
  try {
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a module-scoped var WebSocket keeps the bundled global", () => {
  const directory = mkdtempSync(join(tmpdir(), "scriptc-web-socket-"));
  writeFileSync(join(directory, "other.ts"), "var WebSocket = 1\nexport const n = WebSocket\n");
  const file = join(directory, "entry.ts");
  writeFileSync(
    file,
    'import { n } from "./other.js"\nconst ws = new WebSocket("wss://example.com")\nconsole.log(n, ws.readyState)\n',
  );
  const load = loadProgram(file);
  try {
    // other.ts's top-level var is module-scoped, not the global binding: the
    // bundled global must still reach entry.ts.
    expect(checkPreflight(load)).toEqual([]);
  } finally {
    load.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});
