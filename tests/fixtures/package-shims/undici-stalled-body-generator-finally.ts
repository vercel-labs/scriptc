/* 1573 follow-up: a Web-stream upload source whose pending finally throws
 * when the stopped iterator's return() runs — the rejection of that promise
 * must not become an unhandled rejection while the peer disconnects. */
import { request } from "undici";
import * as net from "node:net";

const peer = net.createServer((sock) => {
  let head = "";
  sock.on("error", () => {});
  sock.on("data", (chunk: Buffer) => {
    head += chunk.toString("latin1");
    if (head.includes("\r\n\r\n")) sock.destroy();
  });
});

async function* source(): AsyncIterable<Uint8Array> {
  try {
    yield Buffer.alloc(512, 97);
    await new Promise<void>(() => {});
  } finally {
    throw new Error("finally failed");
  }
}

peer.listen(0, "127.0.0.1", () => {
  const address = peer.address();
  if (address === null || typeof address === "string") return;
  request(`http://127.0.0.1:${address.port}/`, { method: "POST", body: source() })
    .then(() => {
      console.log("resolved");
    })
    .catch((err: unknown) => {
      const code = err instanceof Error ? (err as { code?: string }).code : undefined;
      console.log("rejected", String(code ?? (err instanceof Error ? err.message : err)));
    });
  setTimeout(() => {
    console.log("survived");
    peer.close();
  }, 300);
});
