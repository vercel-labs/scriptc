import * as http from "node:http";
import type { Socket } from "node:net";
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

// A WebSocket send whose Blob body cannot be read queues its error for a
// later tick. The queue belongs to the sending thread's exit cleanup, which a
// process 'exit' listener runs past: a send there starts a new queue and must
// register that thread's cleanup again, so nothing it holds outlives the
// process. Node drops both errors: the first is reported as the unhandled
// rejection it is, the second the exit path never raises.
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
  socket.on("error", () => socket.destroy());
}

/** A Blob whose file is gone: the read that answers its body fails. */
async function unreadableBlob(): Promise<Blob> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ws-exit-send-"));
  const file = join(dir, "payload.bin");
  writeFileSync(file, "payload");
  const blob = await openAsBlob(file);
  rmSync(dir, { recursive: true, force: true });
  return blob;
}

const server = http.createServer((_request, response) => {
  response.writeHead(426);
  response.end();
});
server.on("upgrade", (request, socket) => acceptUpgrade(request, socket));
await new Promise<void>((resolve) => server.listen(0, resolve));
const port = (server.address() as { port: number }).port;

const socket = new WebSocket("ws://127.0.0.1:" + String(port) + "/exit");
await new Promise<void>((resolve, reject) => {
  socket.onopen = () => resolve();
  socket.onerror = () => reject(new Error("the websocket never opened"));
});
console.log("open");

const first = await unreadableBlob();
const second = await unreadableBlob();

// The first send queues its error with the thread's exit cleanup registered.
await new Promise<void>((resolve) => {
  process.on("unhandledRejection", (reason: unknown) => {
    const error = reason as Error;
    console.log("unreadable", `${error.name}: ${error.message}`);
    resolve();
  });
  socket.send(first);
});

// The listener runs after that cleanup: this send starts a second queue.
process.on("exit", () => {
  socket.send(second);
  console.log("exit send");
});
process.exit(0);
