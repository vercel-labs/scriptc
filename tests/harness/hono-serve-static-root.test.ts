/* `serveStatic` resolves an omitted, `{}` or `root: ""` option against the
 * current working directory, never the filesystem root, and a request path,
 * `path` option, rewrite or directory `index` that would leave the root is
 * not served: `onNotFound` runs, then `next()`. Containment is lexical, so a
 * link inside the root, or a root that is itself a link, keeps the path it
 * spells, and a precompressed variant is held to the root before it is read.
 * The program runs with the shim; Node's reference for the ordinary corpus
 * program covers the rest of the middleware. */
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

test("serveStatic keeps every served path inside its root", async () => {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-serve-static-root-"));
  scratch.push(dir);
  cpSync(join(repoRoot, "tests/corpus/hono-serve-static/node_modules"), join(dir, "node_modules"), {
    recursive: true,
  });
  mkdirSync(join(dir, "public"));
  mkdirSync(join(dir, "public", "sub"));
  mkdirSync(join(dir, "public-secret"));
  writeFileSync(join(dir, "page.txt"), "page-from-cwd");
  writeFileSync(join(dir, "index.html"), "<h1>cwd-index</h1>");
  writeFileSync(join(dir, "secret.txt"), "outside-public");
  writeFileSync(join(dir, "public", "asset.txt"), "public-asset");
  writeFileSync(join(dir, "public", "index.html"), "<h1>public-index</h1>");
  writeFileSync(join(dir, "public", "sub", "index.html"), "<h1>sub-index</h1>");
  writeFileSync(join(dir, "public-secret", "file.txt"), "sibling-secret");
  writeFileSync(join(dir, "root.txt"), "root-file");
  writeFileSync(join(dir, "root.txt.gz"), "root-gzip-sibling");
  writeFileSync(join(dir, "public", "asset.txt.gz"), "public-asset-gzip");
  symlinkSync(join(dir, "secret.txt"), join(dir, "public", "link.txt"));
  symlinkSync(join(dir, "public"), join(dir, "link-root"));
  writeFileSync(
    join(dir, "main.ts"),
    `import {
  serveStatic,
  type ServeStaticContext,
  type ServeStaticHandler,
} from "@hono/node-server/serve-static";

async function readAll(stream: ReadableStream): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    text += decoder.decode(next.value as Uint8Array, { stream: true });
  }
  return text + decoder.decode();
}

// Each case prints what happened in order, so "onNotFound,next" shows that
// the callback ran before next() and "served" shows it did not run at all.
let events: string[] = [];

function notFound(): void {
  events.push("onNotFound");
}

async function ask(
  label: string,
  handler: ServeStaticHandler,
  path: string,
  headers: Record<string, string> = {},
): Promise<void> {
  events = [];
  let pending: ReadableStream | null = null;
  let code = 0;
  const sent: Record<string, string> = {};
  const context: ServeStaticContext = {
    finalized: false,
    req: {
      method: "GET",
      path,
      header: (name: string): string | undefined => headers[name.toLowerCase()],
    },
    header: (name: string, value: string): void => {
      sent[name.toLowerCase()] = value;
    },
    status: (status: number): void => {
      code = status;
    },
    body: (body: ReadableStream | null, status = 200): Response => {
      pending = body;
      code = status;
      return new Response(null, { status });
    },
  };
  const result = await handler(context, async () => {
    events.push("next");
  });
  const text = pending === null ? "" : await readAll(pending);
  if (result !== undefined) events.push("served");
  // A line carries a Content-Encoding only when one was set, so every other
  // case prints what it did before.
  const fields = [label, code.toString(), events.join(",")];
  const encoding = sent["content-encoding"];
  if (encoding !== undefined) fields.push("content-encoding=" + encoding);
  fields.push(JSON.stringify(text));
  console.log(fields.join(" "));
}

const cwd = process.cwd();

// An omitted, "{}" or "" root is the working directory.
await ask("default", serveStatic(), "/page.txt");
await ask("default-dir", serveStatic(), "/");
await ask("empty-object", serveStatic({}), "/page.txt");
await ask("empty-string", serveStatic({ onNotFound: notFound, root: "" }), "/page.txt");
await ask("dot-slash", serveStatic({ onNotFound: notFound, root: "./" }), "/page.txt");
await ask("dot", serveStatic({ onNotFound: notFound, root: "." }), "/page.txt");

// ... and never the filesystem root, where these files exist.
await ask("default-not-fs-root", serveStatic({ onNotFound: notFound }), "/etc/passwd");
await ask("empty-string-not-fs-root", serveStatic({ onNotFound: notFound, root: "" }), "/etc/passwd");

// A subdirectory root serves its own files and index.
await ask("public", serveStatic({ onNotFound: notFound, root: "./public" }), "/asset.txt");
await ask("public-dir", serveStatic({ onNotFound: notFound, root: "./public" }), "/");
await ask("public-missing", serveStatic({ onNotFound: notFound, root: "./public" }), "/page.txt");

// An explicit "/" still names absolute paths.
await ask("slash-root", serveStatic({ onNotFound: notFound, root: "/" }), cwd + "/page.txt");

// Paths that leave the root are not served.
await ask("request-escape", serveStatic({ onNotFound: notFound, root: "./public" }), "/../secret.txt");
await ask(
  "request-encoded-escape",
  serveStatic({ onNotFound: notFound, root: "./public", allowPercentInPath: true }),
  "/%2e%2e/secret.txt",
);
await ask("path-option-escape", serveStatic({ onNotFound: notFound, root: "./public", path: "../secret.txt" }), "/");
await ask(
  "rewrite-escape",
  serveStatic({ onNotFound: notFound, root: "./public", rewriteRequestPath: () => "../secret.txt" }),
  "/ignored",
);
await ask(
  "rewrite-absolute-escape",
  serveStatic({ onNotFound: notFound, root: "./public", rewriteRequestPath: () => "/../secret.txt" }),
  "/ignored",
);

// A leading slash in a rewrite names a file under the root...
await ask(
  "rewrite-leading-slash",
  serveStatic({ onNotFound: notFound, root: "./public", rewriteRequestPath: () => "/asset.txt" }),
  "/ignored",
);
// ... and an absolute rewrite is still one under a relative root: it is
// joined with the root rather than leaving it.
await ask(
  "rewrite-absolute-under-root",
  serveStatic({ onNotFound: notFound, root: "./public", rewriteRequestPath: () => cwd + "/secret.txt" }),
  "/ignored",
);
// With "/" as the root, an absolute rewrite names the file it spells.
await ask(
  "rewrite-absolute-with-slash-root",
  serveStatic({ onNotFound: notFound, root: "/", rewriteRequestPath: () => cwd + "/page.txt" }),
  "/ignored",
);
// The path option follows the same rule.
await ask("path-option", serveStatic({ onNotFound: notFound, root: "./public", path: "/asset.txt" }), "/");

// A sibling directory that shares the root's name prefix is not inside it,
// though a plain prefix comparison of the two paths would say it is.
await ask(
  "sibling-prefix-path-option",
  serveStatic({ onNotFound: notFound, root: "./public", path: "../public-secret/file.txt" }),
  "/",
);
await ask(
  "sibling-prefix-rewrite",
  serveStatic({ onNotFound: notFound, root: "./public", rewriteRequestPath: () => "../public-secret/file.txt" }),
  "/ignored",
);
// The file exists and is served from its own directory.
await ask("sibling-root", serveStatic({ onNotFound: notFound, root: "./public-secret" }), "/file.txt");

// Containment is lexical, so a link inside the root is served by the path it
// is reached through even when it points outside the root...
await ask("link-inside-root", serveStatic({ onNotFound: notFound, root: "./public" }), "/link.txt");
// ... and a root that is itself a link serves what it names.
await ask("symlinked-root", serveStatic({ onNotFound: notFound, root: "./link-root" }), "/asset.txt");

// A directory index inside the root is served...
await ask("sub-directory-index", serveStatic({ onNotFound: notFound, root: "./public" }), "/sub");
// ... while a configured index that leaves it is not, for a directory at the
// root and for one below it.
await ask(
  "index-escape",
  serveStatic({ onNotFound: notFound, root: "./public", index: "../secret.txt" }),
  "/",
);
await ask(
  "index-escape-deeper",
  serveStatic({ onNotFound: notFound, root: "./public", index: "../../secret.txt" }),
  "/sub",
);
// An index that names a path inside the root is still served, however it is
// spelled.
await ask(
  "index-inside-root",
  serveStatic({ onNotFound: notFound, root: "./public", index: "../public/sub/index.html" }),
  "/",
);
await ask(
  "index-leading-slash",
  serveStatic({ onNotFound: notFound, root: "./public", index: "/sub/index.html" }),
  "/",
);

// A precompressed variant inside the root is served with its encoding...
await ask(
  "precompressed-inside-root",
  serveStatic({ onNotFound: notFound, root: "./public", precompressed: true }),
  "/asset.txt",
  { "accept-encoding": "gzip" },
);
// ... while one beside a path that is the root itself is not: the suffix names
// a sibling of the root, so it is held to the root before it is read.
await ask(
  "precompressed-root-sibling",
  serveStatic({ onNotFound: notFound, root: "./root.txt", precompressed: true }),
  "/",
  { "accept-encoding": "gzip" },
);
`,
  );
  const result = await compile(join(dir, "main.ts"), {
    outPath: join(dir, "program"),
    outDir: dir,
    sanitize,
  });
  expect(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics)).toBe(true);
  if (!result.ok) return;
  const { stdout, stderr } = await execFileAsync(result.binaryPath, [], {
    encoding: "utf8",
    cwd: dir,
  });
  expect(stderr).toBe("");
  expect(stdout.trim().split("\n")).toEqual([
    'default 200 served "page-from-cwd"',
    'default-dir 200 served "<h1>cwd-index</h1>"',
    'empty-object 200 served "page-from-cwd"',
    'empty-string 200 served "page-from-cwd"',
    'dot-slash 200 served "page-from-cwd"',
    'dot 200 served "page-from-cwd"',
    'default-not-fs-root 0 onNotFound,next ""',
    'empty-string-not-fs-root 0 onNotFound,next ""',
    'public 200 served "public-asset"',
    'public-dir 200 served "<h1>public-index</h1>"',
    'public-missing 0 onNotFound,next ""',
    'slash-root 200 served "page-from-cwd"',
    'request-escape 0 onNotFound,next ""',
    'request-encoded-escape 0 onNotFound,next ""',
    'path-option-escape 0 onNotFound,next ""',
    'rewrite-escape 0 onNotFound,next ""',
    'rewrite-absolute-escape 0 onNotFound,next ""',
    'rewrite-leading-slash 200 served "public-asset"',
    'rewrite-absolute-under-root 0 onNotFound,next ""',
    'rewrite-absolute-with-slash-root 200 served "page-from-cwd"',
    'path-option 200 served "public-asset"',
    'sibling-prefix-path-option 0 onNotFound,next ""',
    'sibling-prefix-rewrite 0 onNotFound,next ""',
    'sibling-root 200 served "sibling-secret"',
    'link-inside-root 200 served "outside-public"',
    'symlinked-root 200 served "public-asset"',
    'sub-directory-index 200 served "<h1>sub-index</h1>"',
    'index-escape 0 onNotFound,next ""',
    'index-escape-deeper 0 onNotFound,next ""',
    'index-inside-root 200 served "<h1>sub-index</h1>"',
    'index-leading-slash 200 served "<h1>sub-index</h1>"',
    'precompressed-inside-root 200 served content-encoding=gzip "public-asset-gzip"',
    'precompressed-root-sibling 200 served "root-file"',
  ]);
}, 300_000);
