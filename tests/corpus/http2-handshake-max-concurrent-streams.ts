// performServerHandshake(socket, options) with settings.maxConcurrentStreams:
// the limit is advertised in the session's SETTINGS and enforced when the
// peer opens streams, so a raw peer that ignores it and opens a second
// concurrent stream has that stream refused with RST_STREAM(REFUSED_STREAM)
// while the first one runs.
import * as http2 from "node:http2";
import * as net from "node:net";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
// :method GET, :scheme http, :path /, :authority "localhost" — static and
// never-indexed entries, so the same block is valid twice.
const HEADERS = Buffer.from([
  0x82, 0x86, 0x84, 0x01, 0x09, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x68, 0x6f, 0x73, 0x74,
]);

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
  let streams = 0;
  let session: http2.ServerHttp2Session | null = null;
  const server = net.createServer((socket) => {
    const connected = http2.performServerHandshake(socket, { settings: { maxConcurrentStreams: 1 } });
    session = connected;
    connected.on("error", () => {});
    connected.on("stream", (stream) => {
      streams++;
      stream.on("error", () => {});
      lines.push(`stream ${stream.id}`);
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const socket = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
    let all = Buffer.alloc(0);
    const rsts: string[] = [];
    socket.on("data", (chunk) => {
      all = Buffer.concat([all, chunk]);
    });
    socket.write(Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"));
    socket.write(frame(4, 0, 0, Buffer.alloc(0)));
    setTimeout(() => {
      socket.write(frame(1, 0x4, 1, HEADERS));
      setTimeout(() => {
        socket.write(frame(1, 0x4, 3, HEADERS));
        setTimeout(() => {
          let off = 0;
          while (all.length - off >= 9) {
            const len = (all[off]! << 16) | (all[off + 1]! << 8) | all[off + 2]!;
            if (all.length - off < 9 + len) break;
            if (all[off + 3] === 3) {
              rsts.push(`rst ${all.readUInt32BE(off + 5) & 0x7fffffff} ${all.readUInt32BE(off + 9)}`);
            }
            off += 9 + len;
          }
          for (const rst of rsts) lines.push(rst);
          lines.push(`streams ${streams}`);
          lines.push(`session alive ${session !== null && !session.destroyed}`);
          socket.destroy();
          server.close(() => resolve());
        }, 300);
      }, 200);
    }, 200);
  });
});

for (const line of lines.sort()) console.log(line);
