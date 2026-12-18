// performServerHandshake(socket, options) with settings.headerTableSize: the
// advertised size is the HPACK decoder's ceiling, so a peer that raises its
// dynamic table to that size after acknowledging the session's SETTINGS is
// accepted and its request answered (a decoder capped at the default 4096
// closes the connection with a compression error instead).
import * as http2 from "node:http2";
import * as net from "node:net";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
// :method GET, :scheme http, :path /, :authority "localhost" — static and
// never-indexed entries.
const HEADERS = Buffer.from([
  0x82, 0x86, 0x84, 0x01, 0x09, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x68, 0x6f, 0x73, 0x74,
]);
// A dynamic table size update to 65536: 001 with the 31 prefix remainder in
// base-128 (0x81 0xff 0x03), then the request's fields.
const TABLE_UPDATE = Buffer.from([0x3f, 0xe1, 0xff, 0x03]);
const BLOCK = Buffer.concat([TABLE_UPDATE, HEADERS]);

function frame(type: number, flags: number, streamId: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(9);
  head[0] = payload.length >> 16;
  head[1] = (payload.length >> 8) & 0xff;
  head[2] = payload.length & 0xff;
  head[3] = type;
  head[4] = flags;
  head.writeUInt32BE(streamId, 5);
  return Buffer.concat([head, payload]);
}

await new Promise<void>((resolve) => {
  let session: http2.ServerHttp2Session | null = null;
  const server = net.createServer((socket) => {
    const connected = http2.performServerHandshake(socket, {
      settings: { headerTableSize: 65536 },
    });
    session = connected;
    connected.on("error", () => {});
    connected.on("stream", (stream) => {
      lines.push(`stream ${stream.id}`);
      stream.on("error", () => {});
      stream.respond({ ":status": 200 });
      stream.end("ok");
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const socket = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
    let all = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      all = Buffer.concat([all, chunk]);
    });
    socket.write(Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"));
    socket.write(frame(4, 0, 0, Buffer.alloc(0)));
    setTimeout(() => {
      // Acknowledge the session's SETTINGS, then raise the dynamic table.
      socket.write(frame(4, 1, 0, Buffer.alloc(0)));
      setTimeout(() => {
        socket.write(frame(1, 0x5, 1, BLOCK));
        setTimeout(() => {
          let off = 0;
          while (all.length - off >= 9) {
            const len = (all[off]! << 16) | (all[off + 1]! << 8) | all[off + 2]!;
            if (all.length - off < 9 + len) break;
            const type = all[off + 3]!;
            const sid = all.readUInt32BE(off + 5) & 0x7fffffff;
            if (type === 1) lines.push(`headers ${sid}`);
            else if (type === 3) lines.push(`rst ${sid} ${all.readUInt32BE(off + 9)}`);
            else if (type === 7) lines.push(`goaway ${all.readUInt32BE(off + 13)}`);
            else if (type === 0) lines.push(`data ${sid}`);
            off += 9 + len;
          }
          lines.push(`session alive ${session !== null && !session.destroyed}`);
          socket.destroy();
          server.close(() => resolve());
        }, 400);
      }, 100);
    }, 100);
  });
});

for (const line of lines.sort()) console.log(line);
