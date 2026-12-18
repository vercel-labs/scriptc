// A transport error after a successful WebSocket upgrade belongs to the
// WebSocket, not to the HTTP client's connection: the socket's native ctx is
// the ScrWs by then, so the inherited HTTP error callback would read a
// ScrHttpConn out of it (a sanitized-lane heap-buffer-overflow in
// scr_http_conn_err). The server writes a frame the client has not read and
// resets the connection, so the client's next read is ECONNRESET: Node emits
// 'error' then the unclean 1006 'close'.
import * as http from "node:http";
import { type IncomingMessage } from "node:http";
import { type Socket } from "node:net";
import { createHash } from "node:crypto";
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const acceptFor = (key: string): string => createHash("sha1").update(key + GUID).digest("base64");
const lines: string[] = [];
const server = http.createServer();
let upgraded: Socket | null = null;
server.on("upgrade", (req: IncomingMessage, socket: Socket) => {
  socket.on("error", () => {});
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + acceptFor(String(req.headers["sec-websocket-key"])) + "\r\n\r\n");
  upgraded = socket;
});
server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as { port: number }).port;
  const ws = new WebSocket("ws://127.0.0.1:" + String(port) + "/");
  ws.onopen = () => lines.push("open");
  ws.onerror = () => lines.push("error");
  ws.onclose = (e: CloseEvent) => lines.push("close " + String(e.code) + " " + String(e.wasClean));
  const wait = (): void => {
    if (upgraded === null) { setTimeout(wait, 1); return; }
    const s = upgraded;
    // Send a frame the client has not read, then reset the connection so the
    // client's next read is ECONNRESET (a socket error), not a FIN.
    s.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
    setTimeout(() => { s.resetAndDestroy(); }, 30);
  };
  wait();
  setTimeout(() => {
    ws.close();
    server.close(() => console.log(lines.join("|")));
  }, 300);
});
