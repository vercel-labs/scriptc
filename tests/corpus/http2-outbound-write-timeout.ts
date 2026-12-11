// Active outbound HTTP/2 writes refresh session, server, and stream idle
// timeouts even when the peer sends no inbound frames during the transfer,
// and the idle timeout still fires once outbound traffic stops.
import * as http2 from "node:http2";
import * as net from "node:net";

// Client preface + empty SETTINGS + HEADERS(stream 1, END_HEADERS|END_STREAM):
// :method=GET, :path=/, :scheme=http, :authority=localhost.
const REQUEST = Buffer.from([
  0x50, 0x52, 0x49, 0x20, 0x2a, 0x20, 0x48, 0x54, 0x54, 0x50, 0x2f, 0x32, 0x2e, 0x30, 0x0d, 0x0a,
  0x0d, 0x0a, 0x53, 0x4d, 0x0d, 0x0a, 0x0d, 0x0a,
  // SETTINGS (empty)
  0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00,
  // HEADERS on stream 1, flags=END_STREAM|END_HEADERS (0x05), len=14
  0x00, 0x00, 0x0e, 0x01, 0x05, 0x00, 0x00, 0x00, 0x01,
  // HPACK block: :method GET, :path /, :scheme http, :authority localhost
  0x82, 0x84, 0x86, 0x41, 0x09, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x68, 0x6f, 0x73, 0x74,
]);

const CHUNK = Buffer.alloc(1024, 0x61);
const CHUNKS = 8; // 8 KiB total: stays well inside the 64 KiB initial window

async function runStreamingCase(
  label: string,
  mode: "session" | "server" | "server-unhandled",
): Promise<void> {
  await new Promise<void>((resolve) => {
    const server = http2.createServer();
    let srvTimeouts = 0;
    let sessTimeouts = 0;
    let streamTimeouts = 0;
    if (mode === "server") {
      server.setTimeout(120);
      server.on("timeout", () => {
        srvTimeouts += 1;
      });
    } else if (mode === "server-unhandled") {
      // Unhandled server timeout destroys an idle session; active outbound
      // writes must keep it alive through the full transfer.
      server.setTimeout(120);
    }
    server.on("sessionError", () => {});
    server.on("session", (sess) => {
      if (mode === "session") {
        sess.setTimeout(120);
        sess.on("timeout", () => {
          sessTimeouts += 1;
        });
      }
    });
    server.on("stream", (stream) => {
      stream.on("error", () => {});
      stream.setTimeout(120);
      stream.on("timeout", () => {
        streamTimeouts += 1;
      });
      stream.respond({ ":status": 200 });
      let sent = 0;
      const sendNext = (): void => {
        if (stream.destroyed) return;
        sent += 1;
        if (sent < CHUNKS) {
          stream.write(CHUNK);
          setTimeout(sendNext, 45);
        } else {
          stream.end(CHUNK);
        }
      };
      setTimeout(sendNext, 45);
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      // Raw peer sends only the request and stays silent (no WINDOW_UPDATE or
      // SETTINGS ACK) so only outbound server writes refresh the timers.
      const raw = net.connect(port, "127.0.0.1", () => {
        raw.write(REQUEST);
      });
      raw.on("error", () => {});
      let buf = Buffer.alloc(0);
      let dataBytes = 0;
      let sawEndStream = false;
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        console.log(
          `${label}: bytes=${dataBytes} end=${sawEndStream} srvT=${srvTimeouts} sessT=${sessTimeouts} streamT=${streamTimeouts}`,
        );
        raw.destroy();
        server.close(() => resolve());
      };
      raw.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 9) {
          const len = buf.readUIntBE(0, 3);
          if (buf.length < 9 + len) break;
          const type = buf.readUInt8(3);
          const flags = buf.readUInt8(4);
          buf = buf.subarray(9 + len);
          if (type === 0) {
            dataBytes += len;
            if ((flags & 0x01) !== 0) {
              sawEndStream = true;
              finish();
              return;
            }
          }
        }
      });
      raw.on("close", finish);
    });
  });
}

async function runIdleAfterTransferCase(): Promise<void> {
  await new Promise<void>((resolve) => {
    const server = http2.createServer();
    let sessTimeouts = 0;
    server.on("sessionError", () => {});
    server.on("session", (sess) => {
      sess.setTimeout(80);
      sess.on("timeout", () => {
        sessTimeouts += 1;
      });
    });
    server.on("stream", (stream) => {
      stream.on("error", () => {});
      stream.respond({ ":status": 200 });
      stream.end(CHUNK);
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      const raw = net.connect(port, "127.0.0.1", () => {
        raw.write(REQUEST);
      });
      raw.on("error", () => {});
      raw.resume();
      setTimeout(() => {
        console.log(`idle-after-write: fired=${sessTimeouts > 0}`);
        raw.destroy();
        server.close(() => resolve());
      }, 220);
    });
  });
}

async function main(): Promise<void> {
  await runStreamingCase("session-timeout", "session");
  await runStreamingCase("server-timeout", "server");
  await runStreamingCase("server-unhandled", "server-unhandled");
  await runIdleAfterTransferCase();
}

void main();
