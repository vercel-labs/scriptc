// performServerHandshake with a headerTableSize 65536 that is later lowered
// to 4096 on the same session: after the peer acknowledges the lowered
// SETTINGS the shared HPACK table is clamped and its entries evicted, so a
// header block that references an evicted index is a connection error of
// type COMPRESSION_ERROR (RFC 7540 4.3), as Node answers it.
import * as http2 from "node:http2";
import * as net from "node:net";
import type { AddressInfo } from "node:net";

const STATIC_REQUEST = Buffer.from([
  0x82, 0x86, 0x84, 0x01, 0x09, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x68, 0x6f, 0x73, 0x74,
]);
function literal(valueLen: number): Buffer {
  const name = Buffer.from("x-fill");
  const value = Buffer.alloc(valueLen, "a");
  const lenBytes: number[] = [];
  if (valueLen < 127) lenBytes.push(valueLen);
  else {
    lenBytes.push(0x7f);
    let rest = valueLen - 127;
    while (rest >= 128) { lenBytes.push((rest % 128) | 0x80); rest = Math.floor(rest / 128); }
    lenBytes.push(rest);
  }
  return Buffer.concat([Buffer.from([0x40, name.length]), name, Buffer.from(lenBytes), value]);
}
function frame(type: number, flags: number, streamId: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(9);
  head[0] = payload.length >> 16; head[1] = (payload.length >> 8) & 0xff; head[2] = payload.length & 0xff;
  head[3] = type; head[4] = flags; head.writeUInt32BE(streamId, 5);
  return Buffer.concat([head, payload]);
}
const lines: string[] = [];
await new Promise<void>((resolve) => {
  let session: http2.ServerHttp2Session | null = null;
  const server = net.createServer((socket) => {
    const connected = http2.performServerHandshake(socket, { settings: { headerTableSize: 65536 } });
    session = connected;
    connected.on("error", () => {});
    connected.on("stream", (stream) => {
      lines.push(`stream ${stream.id}`);
      stream.on("error", () => {});
      stream.respond({ ":status": 200 });
      stream.end("ok");
      if (stream.id === 1) connected.settings({ headerTableSize: 4096 });
    });
  });
  server.listen(0, "127.0.0.1", () => {
    const socket = net.connect((server.address() as AddressInfo).port, "127.0.0.1");
    let all = Buffer.alloc(0);
    socket.on("data", (c) => { all = Buffer.concat([all, c]); });
    socket.write(Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"));
    socket.write(frame(4, 0, 0, Buffer.alloc(0)));
    socket.write(frame(4, 1, 0, Buffer.alloc(0)));
    setTimeout(() => {
      socket.write(
        frame(
          1,
          0x5,
          1,
          Buffer.concat([Buffer.from([0x3f, 0xe1, 0xff, 0x03]), STATIC_REQUEST, literal(5000)]),
        ),
      );
      setTimeout(() => {
        socket.write(frame(4, 1, 0, Buffer.alloc(0)));  // ack the lowered SETTINGS
        setTimeout(() => {
          socket.write(frame(1, 0x5, 3, Buffer.concat([STATIC_REQUEST, Buffer.from([0xbe])])));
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
              else if (type === 4) lines.push(`settings flags${all[off + 4]}`);
              off += 9 + len;
            }
            lines.push(`alive ${session !== null && !session.destroyed}`);
            socket.destroy();
            server.close(() => resolve());
          }, 500);
        }, 100);
      }, 400);
    }, 100);
  });
});
for (const l of lines.sort()) console.log(l);
