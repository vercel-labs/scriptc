import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as http from "node:http";
import type { Socket } from "node:net";
import { mkdtempSync, openAsBlob, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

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

function describeError(error: Error): string {
  return `${error.name}: ${error.message}`;
}

function echoFrames(socket: Socket): void {
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 2) {
      const opcode = pending[0] & 0x0f;
      const masked = (pending[1] & 0x80) !== 0;
      let length = pending[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (pending.length < 4) break;
        length = (pending[2] << 8) | pending[3];
        offset = 4;
      }
      const maskAt = offset;
      if (masked) offset += 4;
      if (pending.length < offset + length) break;
      let payload = pending.subarray(offset, offset + length);
      if (masked) {
        const unmasked = Buffer.alloc(length);
        for (let i = 0; i < length; i++) unmasked[i] = payload[i] ^ pending[maskAt + (i & 3)];
        payload = unmasked;
      }
      pending = pending.subarray(offset + length);
      if (opcode === 8) {
        socket.write(serverFrame(8, payload));
        socket.end();
        continue;
      }
      console.log("server", opcode, payload.length, JSON.stringify(payload.toString("utf8")));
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

async function objectUrls(): Promise<void> {
  const blob = new Blob(["hello world"], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  console.log("url", url.startsWith("blob:nodedata:"), URL.canParse(url), new URL(url).protocol);
  const response = await fetch(url);
  console.log(
    "fetch",
    response.status,
    response.statusText,
    response.headers.get("content-type"),
    response.headers.get("content-length"),
    await response.text(),
  );
  console.log("reuse", await (await fetch(url)).text());
  const file = new File(["file body"], "body.txt", { type: "text/x-test" });
  const fileUrl = URL.createObjectURL(file);
  const fileResponse = await fetch(fileUrl);
  console.log("file fetch", fileResponse.status, fileResponse.headers.get("content-type"), await fileResponse.text());
  let failure: string;
  try {
    await fetch(url, { method: "POST" });
    failure = "resolved";
  } catch (error) {
    failure = describeError(error as Error);
  }
  console.log("post", failure);
  URL.revokeObjectURL(url);
  URL.revokeObjectURL(fileUrl);
  try {
    await fetch(url);
    failure = "resolved";
  } catch (error) {
    failure = describeError(error as Error);
  }
  console.log("revoked", failure);
  URL.revokeObjectURL(url);
  URL.revokeObjectURL("blob:nodedata:missing");
  console.log("revoke twice ok");
}

async function structured(): Promise<void> {
  const blob = new Blob(["clone me"], { type: "text/plain" });
  const copy = structuredClone(blob);
  console.log("clone", copy instanceof Blob, copy !== blob, copy.size, copy.type, await copy.text());
  const file = new File(["clone file"], "clone.txt", { type: "text/x" });
  const fileCopy = structuredClone(file);
  console.log(
    "file clone",
    fileCopy instanceof File,
    fileCopy.name,
    fileCopy.size,
    fileCopy.type,
    await fileCopy.text(),
  );
}

async function throughWorker(blob: Blob, file: File): Promise<void> {
  const worker = new Worker(new URL(import.meta.url), { workerData: { blob, file } });
  const message = await new Promise<{
    seen: string;
    blob: Blob;
    file: File;
  }>((resolve, reject) => {
    worker.on("message", resolve);
    worker.on("error", reject);
  });
  console.log("worker data", message.seen);
  console.log(
    "worker blob",
    message.blob instanceof Blob,
    message.blob.size,
    message.blob.type,
    (await message.blob.bytes()).join(","),
  );
  console.log("worker file", message.file instanceof File, message.file.name, await message.file.text());
  await worker.terminate();
}

async function websocketBlobs(): Promise<void> {
  await new Promise<void>((resolve) => {
    const server = http.createServer((_request, response) => {
      response.writeHead(426);
      response.end();
    });
    server.on("upgrade", (request, socket) => acceptUpgrade(request, socket));
    server.listen(0, () => {
      const port = (server.address() as { port: number }).port;
      const socket = new WebSocket("ws://127.0.0.1:" + String(port) + "/blobs");
      socket.binaryType = "blob";
      let messages = 0;
      socket.onopen = () => {
        socket.send(new Blob(["blob bytes"], { type: "text/plain" }));
        socket.send(new Blob([new Uint8Array([0, 1, 255])], { type: "application/octet-stream" }));
        socket.send(new Blob(["ünïcode ☃"], { type: "text/plain;charset=utf-8" }));
        socket.send(new Blob([]));
        socket.send(new File(["filedata"], "sent.txt", { type: "text/x" }));
      };
      socket.onmessage = async (event) => {
        messages++;
        const received = event.data as Blob;
        console.log("message", messages, received instanceof Blob, received.size, JSON.stringify(await received.text()));
        if (messages === 5) socket.close(1000, "done");
      };
      socket.onclose = (event) => {
        console.log("close", event.code, event.reason);
        server.close(() => resolve());
      };
    });
  });
}

async function unreadableBlob(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "scriptc-ws-unreadable-"));
  const file = join(dir, "payload.bin");
  writeFileSync(file, "payload");
  const blob = await openAsBlob(file);
  rmSync(dir, { recursive: true, force: true });
  await new Promise<void>((resolve) => {
    const server = http.createServer((_request, response) => {
      response.writeHead(426);
      response.end();
    });
    server.on("upgrade", (request, socket) => acceptUpgrade(request, socket));
    let closed = false;
    const finish = (): void => {
      if (closed) return;
      closed = true;
      server.close(() => resolve());
    };
    server.listen(0, () => {
      const port = (server.address() as { port: number }).port;
      const socket = new WebSocket("ws://127.0.0.1:" + String(port) + "/unreadable");
      process.on("unhandledRejection", (reason: unknown) => {
        const error = reason as Error;
        console.log("unreadable", `${error.name}: ${error.message}`);
        socket.close();
        finish();
      });
      socket.onopen = () => {
        socket.send(blob);
        console.log("unreadable sent");
      };
      socket.onclose = () => finish();
      socket.onerror = () => finish();
    });
  });
}

if (isMainThread) {
  const blob = new Blob(["worker blob"], { type: "text/plain" });
  const file = new File(["worker file"], "worker.txt", { type: "text/x" });
  await objectUrls();
  await structured();
  await throughWorker(blob, file);
  await websocketBlobs();
  await unreadableBlob();
} else {
  const received = workerData as { blob: Blob; file: File };
  const seen = [
    received.blob instanceof Blob,
    received.blob.size,
    received.blob.type,
    await received.blob.text(),
    received.file instanceof File,
    received.file.name,
    received.file.size,
    await received.file.text(),
  ].join(" ");
  parentPort!.postMessage({
    seen,
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: "application/octet-stream" }),
    file: new File(["from worker"], "back.txt", { type: "text/x" }),
  });
}
