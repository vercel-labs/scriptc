import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as http from "node:http";
import type { Socket } from "node:net";
import { createHash } from "node:crypto";

// A WebSocket built on a worker thread. The client's handle operations are
// thread-local, so the constructor installs them on the thread that builds the
// socket before the handle exists: a worker that only inherited the loading
// thread's table traps on its first WebSocket. The connection opens, frames
// echo through the server, and the close frame ends it, all inside the worker.
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function acceptFor(key: string): string {
  return createHash("sha1").update(key + GUID).digest("base64");
}

function serverFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  if (length < 126) return Buffer.concat([Buffer.from([0x80 | opcode, length]), payload]);
  const header = Buffer.alloc(4);
  header[0] = 0x80 | opcode;
  header[1] = 126;
  header[2] = length >> 8;
  header[3] = length & 0xff;
  return Buffer.concat([header, payload]);
}

function echoFrames(socket: Socket): void {
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const opcode = pending[0]! & 0x0f;
      const masked = (pending[1]! & 0x80) !== 0;
      let length = pending[1]! & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (pending.length < 4) break;
        length = (pending[2]! << 8) | pending[3]!;
        offset = 4;
      }
      const maskAt = offset;
      if (masked) offset += 4;
      if (pending.length < offset + length) break;
      let payload = pending.subarray(offset, offset + length);
      if (masked) {
        const unmasked = Buffer.alloc(length);
        for (let i = 0; i < length; i++) unmasked[i] = payload[i]! ^ pending[maskAt + (i & 3)]!;
        payload = unmasked;
      }
      pending = pending.subarray(offset + length);
      if (opcode === 8) {
        socket.write(serverFrame(8, payload));
        socket.end();
        continue;
      }
      socket.write(serverFrame(opcode, payload));
    }
  });
  socket.on("error", () => socket.destroy());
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
  echoFrames(socket);
}

async function main(): Promise<void> {
  const server = http.createServer((_request, response) => {
    response.writeHead(426);
    response.end();
  });
  server.on("upgrade", (request, socket) => acceptUpgrade(request, socket));
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const worker = new Worker(new URL(import.meta.url), { workerData: { port } });
  await new Promise<void>((resolve, reject) => {
    worker.on("message", (line: string) => console.log(line));
    worker.on("error", reject);
    worker.on("exit", () => resolve());
  });
  server.close();
}

if (isMainThread) {
  await main();
} else {
  const job = workerData as { port: number };
  const socket = new WebSocket("ws://127.0.0.1:" + String(job.port) + "/echo");
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error("the websocket never opened"));
  });
  parentPort!.postMessage("open");
  const echoed = new Promise<unknown>((resolve) => {
    socket.onmessage = (event) => resolve(event.data);
  });
  socket.send("worker hello");
  parentPort!.postMessage("echo " + String(await echoed));
  const closed = new Promise<number>((resolve) => {
    socket.onclose = (event) => resolve(event.code);
  });
  socket.close(1000, "done");
  parentPort!.postMessage("close " + String(await closed));
}
