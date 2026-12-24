// TLS over a WebSocket as a Duplex: the shape a proxy tunnel takes when the
// tunnel is a WebSocket. The client wraps its WebSocket in a Duplex (writes
// become binary messages, messages become pushes), the server turns the
// upgraded socket's frames into the other Duplex, and TLS runs across the
// pair untouched — handshake, certificate check, data, close.
import { createHash } from "node:crypto";
import * as http from "node:http";
import type { Socket } from "node:net";
import { readFileSync } from "node:fs";
import { Duplex } from "node:stream";
import * as tls from "node:tls";

const certs = "tests/fixtures/server/certs";
const ca = readFileSync(`${certs}/ca.pem`);
const cert = readFileSync(`${certs}/localhost.pem`);
const key = readFileSync(`${certs}/localhost-key.pem`);
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// One binary frame, unmasked (the server's direction).
function frame(payload: Buffer): Buffer {
  const n = payload.length;
  if (n < 126) return Buffer.concat([Buffer.from([0x82, n]), payload]);
  const head = Buffer.alloc(4);
  head[0] = 0x82;
  head[1] = 126;
  head.writeUInt16BE(n, 2);
  return Buffer.concat([head, payload]);
}

// The server's Duplex over the upgraded socket: parsed client frames in,
// frames out.
function serverDuplex(socket: Socket): Duplex {
  let pending = Buffer.alloc(0);
  let sink: Duplex;
  sink = new Duplex({
    read() {},
    write(chunk: Buffer, _enc: string, done: () => void) {
      socket.write(frame(chunk));
      done();
    },
    destroy(err: Error | null, done: (err: Error | null) => void) {
      socket.destroy();
      done(err);
    },
  });
  socket.on("data", (chunk: Buffer) => {
    pending = Buffer.concat([pending, chunk]);
    for (;;) {
      if (pending.length < 2) return;
      const opcode = pending[0]! & 0x0f;
      const masked = (pending[1]! & 0x80) !== 0;
      let len = pending[1]! & 0x7f;
      let at = 2;
      if (len === 126) {
        if (pending.length < 4) return;
        len = pending.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (pending.length < 10) return;
        len = Number(pending.readBigUInt64BE(2));
        at = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (pending.length < at + maskLen + len) return;
      const mask = pending.subarray(at, at + maskLen);
      at += maskLen;
      const payload = Buffer.from(pending.subarray(at, at + len));
      if (masked) for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
      pending = pending.subarray(at + len);
      if (opcode === 0x8) {
        sink.push(null);
        return;
      }
      if (opcode === 0x2 || opcode === 0x0) sink.push(payload);
    }
  });
  socket.on("end", () => sink.push(null));
  socket.on("close", () => sink.destroy());
  return sink;
}

// The client's Duplex over the page WebSocket: messages in, sends out.
function clientDuplex(ws: WebSocket): Duplex {
  ws.binaryType = "arraybuffer";
  const sink = new Duplex({
    read() {},
    write(chunk: Buffer, _enc: string, done: () => void) {
      ws.send(chunk);
      done();
    },
    destroy(err: Error | null, done: (err: Error | null) => void) {
      ws.close();
      done(err);
    },
  });
  ws.onmessage = (event) => {
    const data = event.data;
    if (data instanceof ArrayBuffer) sink.push(Buffer.from(data));
  };
  ws.onclose = () => sink.push(null);
  return sink;
}

const server = http.createServer();
server.on("upgrade", (req: http.IncomingMessage, socket: Socket, _head: Buffer) => {
  const accept = createHash("sha1")
    .update(String(req.headers["sec-websocket-key"]) + GUID)
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " +
      accept +
      "\r\n\r\n",
  );
  const sock = new tls.TLSSocket(serverDuplex(socket), { isServer: true, cert, key });
  sock.on("secure", () => console.log("server secure", sock.getProtocol()));
  sock.on("data", (chunk: Buffer) => {
    console.log("server data", chunk.toString());
    sock.write("over websocket");
    sock.end();
  });
});

server.listen(0, () => {
  const port = (server.address() as { port: number }).port;
  const ws = new WebSocket("ws://127.0.0.1:" + String(port) + "/");
  ws.onopen = () => {
    const client = tls.connect({ socket: clientDuplex(ws), servername: "localhost", ca });
    client.on("secureConnect", () => {
      console.log("client secureConnect", client.authorized);
      client.write("over tls");
    });
    client.on("data", (chunk: Buffer) => console.log("client data", chunk.toString()));
    client.on("end", () => {
      console.log("client end");
      process.exit(0);
    });
    client.on("error", (err: Error & { code?: string }) => console.log("client error", err.code));
  };
});
