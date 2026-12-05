/* SECURITY 1517, the abort half: aborting a request whose streamed body is
 * stalled destroys the source with the abort's own error — the body sees
 * the AbortError and closes, in Node's order — and frees the connection, so
 * the pool's only slot can carry the next request. */
import { Agent, request } from "undici";
import * as http from "node:http";
import { Readable } from "node:stream";
import * as net from "node:net";

const peer = net.createServer((sock) => {
  sock.on("error", () => {});
  sock.on("data", () => {
    /* read the head and hold the socket open */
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
      const controller = new AbortController();
      const body = new Readable({ read() {} });
      body.push(Buffer.alloc(512, 97));
      const seen: string[] = [];
      body.on("close", () => {
        seen.push("close");
      });
      body.on("error", (err: Error) => {
        seen.push("error:" + err.name + ":" + err.message);
      });
      const pending = request(`http://127.0.0.1:${peerAddress.port}/`, {
        method: "POST",
        body,
        dispatcher: agent,
        signal: controller.signal,
      }).catch((err: unknown) => {
        seen.push("rejected:" + (err instanceof Error ? err.name : "?"));
      });
      setTimeout(() => {
        controller.abort();
      }, 100);
      await pending;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 50);
      });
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
