import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as http from "node:http";
import type { Socket } from "node:net";
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

// A WebSocket send whose Blob body cannot be read reports its error on a later
// tick, after send returns. The send queues that exception on the sending
// thread, and a thread terminated before the tick runs must still free the
// queue and the exception it holds: the sanitized lane's reference-count audit
// reports anything a dead worker leaves behind. Node drops the pending error
// with the thread it belonged to.
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function acceptFor(key: string): string {
  return createHash("sha1").update(key + GUID).digest("base64");
}

function acceptUpgrade(request: http.IncomingMessage, socket: Socket): void {
  const key = String(request.headers["sec-websocket-key"]);
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " +
      acceptFor(key) +
      "\r\n\r\n",
  );
  // The worker is terminated with its send still queued; whichever side
  // notices first, this socket ends here rather than holding the loop.
  socket.on("error", () => socket.destroy());
}

async function main(): Promise<void> {
  const sockets: Socket[] = [];
  const server = http.createServer((_request, response) => {
    response.writeHead(426);
    response.end();
  });
  server.on("upgrade", (request, socket) => {
    sockets.push(socket);
    acceptUpgrade(request, socket);
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;

  const worker = new Worker(new URL(import.meta.url), { workerData: { port } });
  await new Promise<void>((resolve) => {
    worker.on("message", async (message: string) => {
      console.log(message);
      console.log("terminated", await worker.terminate());
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    });
  });
}

/** A Blob whose file is gone: the read that answers its body fails. */
async function unreadableBlob(): Promise<Blob> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ws-queued-blob-"));
  const file = join(dir, "payload.bin");
  writeFileSync(file, "payload");
  const blob = await openAsBlob(file);
  rmSync(dir, { recursive: true, force: true });
  return blob;
}

if (isMainThread) {
  await main();
} else {
  const job = workerData as { port: number };
  const blob = await unreadableBlob();
  const socket = new WebSocket("ws://127.0.0.1:" + String(job.port) + "/queued");
  socket.binaryType = "blob";
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("the websocket never opened"));
  });
  // The body is unreadable: send returns, and the DOMException waits for a
  // tick this thread never reaches.
  socket.send(blob);
  parentPort!.postMessage("sent");
  while (true) {}
}
