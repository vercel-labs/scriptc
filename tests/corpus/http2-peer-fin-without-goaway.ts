// A peer that sends a clean TCP FIN without any HTTP/2 GOAWAY frame closes
// open server streams with NGHTTP2_CANCEL (8) and aborted=true on both Linux
// and Darwin.
import * as http2 from "node:http2";
import * as net from "node:net";

// Client preface + empty SETTINGS + HEADERS(stream 1, END_HEADERS|END_STREAM):
// :method=GET (0x82), :path=/ (0x84), :scheme=http (0x86), :authority=localhost.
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

const server = http2.createServer();
server.on("sessionError", () => {});
server.on("stream", (stream) => {
  stream.on("error", () => {});
  stream.respond({ ":status": 200 });
  stream.write("x");
  stream.on("close", () => {
    console.log(`server close rst=${stream.rstCode} aborted=${stream.aborted}`);
    server.close();
  });
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as net.AddressInfo).port;
  const raw = net.connect(port, "127.0.0.1", () => {
    raw.write(REQUEST);
  });
  raw.on("error", () => {});
  let buf = Buffer.alloc(0);
  let ended = false;
  raw.on("data", (chunk: Buffer) => {
    if (ended) return;
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 9) {
      const len = buf.readUIntBE(0, 3);
      if (buf.length < 9 + len) break;
      const type = buf.readUInt8(3);
      buf = buf.subarray(9 + len);
      // Wait for the server's DATA frame so the stream is open and mid-response
      // before sending a bare TCP FIN without GOAWAY.
      if (type === 0) {
        ended = true;
        raw.end();
        return;
      }
    }
  });
});
