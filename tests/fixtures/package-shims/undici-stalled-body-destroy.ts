/* SECURITY 1517: a peer that drops the socket mid-upload must destroy the
 * stalled body source the way undici's socket teardown does — the Readable
 * receives the socket error and closes — and must free the connection, so
 * the pool's only slot can carry the next request. */
import { Agent, request } from "undici";
import * as http from "node:http";
import { Readable } from "node:stream";
import * as net from "node:net";

const peer = net.createServer((sock) => {
  let head = "";
  sock.on("error", () => {});
  sock.on("data", (chunk: Buffer) => {
    head += chunk.toString("latin1");
    if (head.includes("\r\n\r\n")) sock.destroy();
  });
});

const healthy = http.createServer((_req, res) => {
  res.statusCode = 204;
  res.end();
});

healthy.listen(0, "127.0.0.1", () => {
  const healthyAddress = healthy.address();
  if (healthyAddress === null || typeof healthyAddress === "string") return;
  peer.listen(0, "127.0.0.1", () => {
    const peerAddress = peer.address();
    if (peerAddress === null || typeof peerAddress === "string") return;
    void (async () => {
      const agent = new Agent({ connections: 1 });
      const body = new Readable({ read() {} });
      body.push(Buffer.alloc(512, 97));
      const seen: string[] = [];
      body.on("close", () => {
        seen.push("close");
      });
      body.on("error", (err: Error) => {
        const code = (err as { code?: string }).code;
        seen.push("error:" + String(code ?? err.message));
      });
      try {
        const res = await request(`http://127.0.0.1:${peerAddress.port}/`, {
          method: "POST",
          body,
          dispatcher: agent,
        });
        res.body.destroy();
        seen.push("resolved");
      } catch (err) {
        const code = err instanceof Error ? (err as { code?: string }).code : undefined;
        seen.push("rejected:" + String(code));
      }
      const second = await request(`http://127.0.0.1:${healthyAddress.port}/`, {
        dispatcher: agent,
      });
      await second.body.dump();
      console.log(
        "body",
        seen.join(",") || "none",
        "destroyed",
        String(body.destroyed),
        "second",
        second.statusCode,
      );
      await agent.close();
      peer.close();
      healthy.close();
    })();
  });
});
