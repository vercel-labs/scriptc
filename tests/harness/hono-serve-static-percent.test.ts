/* With `allowPercentInPath`, a routed path's encoded characters name the
 * file they decode to: `/hello%20world.txt` serves `hello world.txt` (a real
 * Hono app delivers the decoded path, and an encoded one is accepted too).
 * The program runs with the shim; Node's reference for the ordinary corpus
 * program covers the rest of the middleware. */
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, expect, test } from "vitest";
import { compile } from "@scriptc/compiler";

const execFileAsync = promisify(execFile);
const repoRoot = join(import.meta.dirname, "../..");
const sanitize = process.env["SCRIPTC_SAN"] === "1";
const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("serveStatic serves an encoded filename with allowPercentInPath", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-serve-static-percent-"));
  scratch.push(dir);
  cpSync(join(repoRoot, "tests/corpus/hono-serve-static/node_modules"), join(dir, "node_modules"), {
    recursive: true,
  });
  writeFileSync(
    join(dir, "main.ts"),
    `import { serveStatic, type ServeStaticContext, type ServeStaticHandler } from "@hono/node-server/serve-static";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "serve-percent-"));
writeFileSync(join(root, "hello world.txt"), "hi-there");

async function call(handler: ServeStaticHandler, path: string): Promise<string> {
  let pending: ReadableStream | null = null;
  let code = 0;
  const context: ServeStaticContext = {
    finalized: false,
    req: { method: "GET", path, header: () => undefined },
    header: () => {},
    status: (status) => { code = status; },
    body: (body, status = 200) => { pending = body; code = status; return new Response(null, { status }); },
  };
  await handler(context, async () => {});
  const stream = pending as ReadableStream | null;
  let text = "";
  const decoder = new TextDecoder();
  if (stream !== null) {
    const reader = stream.getReader();
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      text += decoder.decode(next.value as Uint8Array, { stream: true });
    }
  }
  return code + " " + text + decoder.decode();
}

const middleware = serveStatic({ root, allowPercentInPath: true });
console.log(await call(middleware, "/hello%20world.txt"));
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
  expect(stdout.trim()).toBe("200 hi-there");
}, 300_000);
