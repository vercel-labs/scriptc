// `@hono/node-server/serve-static` compiles natively from scriptc's built-in
// implementation: a file under the root answers with its MIME type, length
// and bytes, a directory serves its index, HEAD sends headers only, a byte
// range answers 206 with the sliced body, and a missing file or a method
// other than GET/HEAD calls next().
import {
  serveStatic,
  type ServeStaticContext,
  type ServeStaticHandler,
} from "@hono/node-server/serve-static";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SHOWN = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "content-encoding",
];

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

async function request(
  handler: ServeStaticHandler,
  method: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<string> {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const sent: Record<string, string> = {};
  const sentLower = new Map<string, string>();
  let pending: ReadableStream | null = null;
  let code = 0;
  let nextCalled = false;
  const context: ServeStaticContext = {
    finalized: false,
    req: {
      method,
      path,
      header: (name: string): string | undefined => lower.get(name.toLowerCase()),
    },
    header(name: string, value: string, options?: { append?: boolean }): void {
      const key = name.toLowerCase();
      if (options?.append === true && sentLower.has(key)) {
        sent[key] = `${sentLower.get(key)}, ${value}`;
      } else {
        sent[key] = value;
      }
      sentLower.set(key, sent[key]!);
    },
    status(status: number): void {
      code = status;
    },
    body(body: ReadableStream | null, status = 200): Response {
      pending = body;
      code = status;
      return new Response(null, { status });
    },
  };
  await handler(context, async () => {
    nextCalled = true;
  });
  const text = pending === null ? "" : await readAll(pending);
  const shown = SHOWN.map((name) => `${name}=${sentLower.get(name) ?? "-"}`).join(" ");
  return `${method} ${path} ${code} next=${nextCalled} ${shown} body=${JSON.stringify(text)}`;
}

const root = mkdtempSync(join(tmpdir(), "scriptc-serve-static-"));
writeFileSync(join(root, "index.html"), "<h1>hello</h1>");
writeFileSync(join(root, "data.txt"), "0123456789");
try {
  const middleware = serveStatic({ root });
  const lines = [
    await request(middleware, "GET", "/index.html"),
    await request(middleware, "GET", "/data.txt"),
    await request(middleware, "GET", "/"),
    await request(middleware, "HEAD", "/data.txt"),
    await request(middleware, "GET", "/data.txt", { Range: "bytes=2-5" }),
    await request(middleware, "GET", "/data.txt", { Range: "bytes=7-" }),
    await request(middleware, "GET", "/missing.txt"),
    await request(middleware, "POST", "/data.txt"),
    await request(middleware, "GET", "/../secret.txt"),
  ];
  for (const line of lines) console.log(line);
} finally {
  rmSync(root, { recursive: true, force: true });
}
