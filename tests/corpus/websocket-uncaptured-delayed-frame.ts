// An open WebSocket whose listeners do not capture the handle stays alive after
// the HTTP 101 upgrade request settles and delivers frames that arrive later in
// a separate read (empty upgrade head).
import * as http from "node:http";
import type { Socket } from "node:net";
import { createHash } from "node:crypto";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function serverFrame(opcode: number, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]);
}

const server = http.createServer();
server.on("upgrade", (req: http.IncomingMessage, socket: Socket) => {
  const key = String(req.headers["sec-websocket-key"]);
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  socket.on("error", () => {});
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      "Sec-WebSocket-Accept: " +
      accept +
      "\r\n\r\n",
  );
  // Delay the first WebSocket frame past the upgrade settle so head is empty.
  setTimeout(() => {
    socket.write(serverFrame(1, Buffer.from("delayed-hello")));
    setTimeout(() => {
      socket.write(serverFrame(8, Buffer.from([0x03, 0xe8])));
      socket.end();
    }, 20);
  }, 30);
  socket.on("data", () => {});
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const ws = new WebSocket("ws://127.0.0.1:" + String(port) + "/");
  ws.onmessage = (event) => {
    console.log("message", String(event.data));
  };
  ws.onclose = (event) => {
    console.log("close", event.code, event.wasClean);
    server.close();
  };
});
