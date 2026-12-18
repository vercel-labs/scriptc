/* A stalled streamed upload must not keep the connection slot reserved. The
 * peer tears the socket down mid-upload; the request fails, the source is
 * aborted where it can be, and the next request on the same pool dials a
 * replacement connection instead of waiting behind a client that is busy
 * forever. undici behaves this way: a socket teardown fails the running
 * request and the client resumes.
 *
 * The bodies fence this in two shapes: a node Readable (abortable through
 * destroy) and an async generator that never yields again (nothing to
 * abort — the slot must still come free). */
import { createServer as createNetServer, type Server as NetServer } from "node:net";
import { Readable } from "node:stream";
import { afterEach, expect, test } from "vitest";
import { Pool } from "../shims/undici/v7.ts";

/** A peer that kills the first connection once a request head has arrived,
 * then answers the second one. */
function stalledPeer(): Promise<{ server: NetServer; port: number; connections: () => number }> {
  return new Promise((resolve) => {
    let connections = 0;
    const server = createNetServer((sock) => {
      connections += 1;
      const n = connections;
      let buf = "";
      sock.on("error", () => {});
      sock.on("data", (chunk: Buffer) => {
        buf += chunk.toString("latin1");
        if (buf.indexOf("\r\n\r\n") === -1) return;
        if (n === 1) {
          // the stalled upload: drop the connection under it
          sock.destroy();
          return;
        }
        sock.write("HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok");
        sock.end();
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({ server, port, connections: () => connections });
    });
  });
}

async function run(origin: string, body: AsyncIterable<Uint8Array | string>): Promise<string[]> {
  const pool = new Pool(origin, { connections: 1 });
  const lines: string[] = [];
  const first = pool.request({ method: "POST", path: "/upload", body });
  const outcome = await first.then(
    (res) => `first resolved ${String(res.statusCode)}`,
    (err: { code?: string }) => `first failed ${String(err.code ?? err.message)}`,
  );
  lines.push(outcome);
  const second = await pool.request({ method: "GET", path: "/second" });
  lines.push(`second ${String(second.statusCode)} ${await second.body.text()}`);
  await pool.close();
  return lines;
}

let peer: NetServer | null = null;
afterEach(() => {
  peer?.close();
  peer = null;
});

test("a socket teardown frees the slot for a replacement connection", async () => {
  const p = await stalledPeer();
  peer = p.server;
  // a Readable that yields one chunk and never ends: abortable
  const body = new Readable({ read() {} });
  body.push(Buffer.from("payload"));
  const lines = await run(`http://127.0.0.1:${p.port}`, body);
  expect(lines).toEqual(["first failed UND_ERR_SOCKET", "second 200 ok"]);
  expect(p.connections()).toBe(2);
});

test("Node's own fetch, undici underneath, recovers from the same teardown", async () => {
  const p = await stalledPeer();
  peer = p.server;
  const body = new Readable({ read() {} });
  body.push(Buffer.from("payload"));
  const origin = `http://127.0.0.1:${p.port}`;
  const firstFailed = await fetch(`${origin}/upload`, {
    method: "POST",
    body,
    duplex: "half",
  } as RequestInit & { duplex: string }).then(
    () => false,
    () => true,
  );
  expect(firstFailed).toBe(true);
  const second = await fetch(`${origin}/second`);
  expect(second.status).toBe(200);
  expect(await second.text()).toBe("ok");
  expect(p.connections()).toBe(2);
});

test("an unabortable stalled source still frees the slot", async () => {
  const p = await stalledPeer();
  peer = p.server;
  async function* body(): AsyncGenerator<string> {
    yield "payload";
    await new Promise<void>(() => {});
  }
  const lines = await run(`http://127.0.0.1:${p.port}`, body());
  expect(lines).toEqual(["first failed UND_ERR_SOCKET", "second 200 ok"]);
  expect(p.connections()).toBe(2);
});
