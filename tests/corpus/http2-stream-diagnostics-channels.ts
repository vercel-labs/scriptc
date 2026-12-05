// The http2 stream diagnostics channels. Node's lib/internal/http2/core.js
// publishes twelve process-global channels around a stream's life:
//
//   http2.client.stream.created        { stream, headers }
//   http2.client.stream.start          { stream, headers }
//   http2.client.stream.bodyChunkSent  { stream, writev, data, encoding }
//   http2.client.stream.bodySent       { stream }
//   http2.client.stream.finish         { stream, headers, flags }
//   http2.client.stream.close          { stream }
//   http2.client.stream.error          { stream, error }
//   http2.server.stream.created/start  { stream, headers }
//   http2.server.stream.finish         { stream, headers, flags }
//   http2.server.stream.close/error    { stream } / { stream, error }
//
// The program subscribes all twelve and records, per message, the key order,
// the stream the message names (compared by identity against the program's
// own stream objects), and the channel-specific fields: the header values the
// block carries (a date header is reported by presence only, its value is
// wall-clock), the writable's writev/data/encoding for a body chunk,
// respond()'s stream-state flags, and the error's name/code/message. A client
// request that resets its stream covers both error channels.
//
// The output is grouped per stream: each stream's channel sequence (created
// before start, bodyChunkSent before bodySent, close before error) plus every
// message's shape. A stream's own sequence is the contract; the interleaving
// BETWEEN streams is the event loop's scheduling, which Node itself batches,
// so streams are reported in a fixed order (client streams by creation, server
// streams by their request path) and their blocks are sorted.
import * as http2 from "node:http2";
import * as dc from "node:diagnostics_channel";
import type { AddressInfo } from "node:net";

interface Recorded {
  name: string;
  stream: any;
  keys: string[];
  detail: string;
  path: string;
}

const recorded: Recorded[] = [];
const bodies: { stream: any; text: string }[] = [];
const clientStreams: any[] = [];
const serverStreams: any[] = [];

function headerDetail(h: any): string {
  const parts: string[] = [];
  if (h[":method"] !== undefined) parts.push(`method=${h[":method"]}`);
  if (h[":path"] !== undefined) parts.push(`path=${h[":path"]}`);
  if (h[":status"] !== undefined) parts.push(`status=${h[":status"]}`);
  if (h["x-a"] !== undefined) parts.push(`x-a=${h["x-a"]}`);
  if (h["x-b"] !== undefined) parts.push(`x-b=${h["x-b"]}`);
  if (h[":authority"] !== undefined) parts.push("authority=yes");
  if (h[":scheme"] !== undefined) parts.push(`scheme=${h[":scheme"]}`);
  parts.push(`date=${Object.prototype.hasOwnProperty.call(h, "date")}`);
  return parts.join(" ");
}

const names = [
  "http2.client.stream.created",
  "http2.client.stream.start",
  "http2.client.stream.bodyChunkSent",
  "http2.client.stream.bodySent",
  "http2.client.stream.finish",
  "http2.client.stream.close",
  "http2.client.stream.error",
  "http2.server.stream.created",
  "http2.server.stream.start",
  "http2.server.stream.finish",
  "http2.server.stream.close",
  "http2.server.stream.error",
];

for (const name of names) {
  dc.subscribe(name, (msg: any) => {
    const keys = Object.keys(msg);
    const parts: string[] = [];
    const path = keys.indexOf("headers") >= 0 ? String(msg.headers[":path"]) : "";
    if (keys.indexOf("headers") >= 0) parts.push(headerDetail(msg.headers));
    if (keys.indexOf("flags") >= 0) parts.push(`flags=${msg.flags}`);
    if (keys.indexOf("writev") >= 0) {
      const data = msg.data;
      const shape = Array.isArray(data)
        ? `array:${data.length}:${data.map((e: any) => `${e.chunk}/${e.encoding}`).join(",")}`
        : `${typeof data}:${String(data)}`;
      parts.push(`writev=${msg.writev} data=${shape} encoding=${JSON.stringify(msg.encoding)}`);
    }
    if (keys.indexOf("error") >= 0) {
      const e = msg.error;
      parts.push(`error=${e.name}/${e.code}/${e.message}`);
    }
    const detail = parts.join(" ");
    recorded.push({ name, stream: msg.stream, keys, detail, path });
  });
}

function shortName(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

// Each stream reports its own channel sequence and every message it saw.
// Ordering within a stream is the contract (created before start,
// bodyChunkSent before bodySent, close before error); the interleaving
// BETWEEN streams is the event loop's timing, which Node itself schedules in
// batches, so it is not compared.
function flush(): void {
  // A server stream is labelled by the request path it carries (the peer's
  // arrival order is a scheduling detail), a client stream by its position
  // in this program.
  const blocks: string[] = [];
  const lines = new Map<string, string[]>();
  function block(label: string, stream: any): void {
    const mine = recorded.filter((r) => r.stream === stream);
    if (mine.length === 0) return;
    const out: string[] = [`${label} sequence=${mine.map((r) => shortName(r.name)).join(",")}`];
    const body = bodies.find((b) => b.stream === stream);
    if (body !== undefined) out.push(`${label} body=${body.text}`);
    for (const r of mine) {
      out.push(`${label} ${shortName(r.name)} keys=${r.keys.join(",")} ${r.detail}`);
    }
    blocks.push(label);
    lines.set(label, out);
  }
  clientStreams.forEach((stream, i) => block(`client#${i + 1}`, stream));
  serverStreams.forEach((stream) => {
    const first = recorded.find((r) => r.stream === stream && r.path !== "");
    block(`server(${first !== undefined ? first.path : "?"})`, stream);
  });
  blocks.sort();
  for (const label of blocks) console.log(lines.get(label)!.join("\n"));
  recorded.length = 0;
}

function runRawServer(done: () => void): void {
  const server = http2.createServer();
  server.on("stream", (stream: http2.ServerHttp2Stream, headers: http2.IncomingHttpHeaders) => {
    serverStreams.push(stream);
    const path = headers[":path"];
    if (path === "/reset") {
      stream.on("error", () => {});
      stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR);
      return;
    }
    stream.respond({ ":status": 200, "x-a": "1" });
    stream.write("h1");
    stream.end("hello");
  });
  server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as AddressInfo).port;
    const client = http2.connect(`http://127.0.0.1:${port}`);
    client.on("connect", () => {
      // 2: the same write shape on a ready session: each chunk is dispatched
      // on its own, so bodyChunkSent reports one chunk at a time.
      const ready = client.request({ ":path": "/ready", ":method": "POST" });
      clientStreams.push(ready);
      ready.setEncoding("utf8");
      let readyBody = "";
      ready.on("data", (d: string) => (readyBody += d));
      ready.write("abc");
      ready.end("de");
      ready.on("end", () => bodies.push({ stream: ready, text: readyBody }));
      // 3: an empty-payload GET: the writable ends inside request().
      const empty = client.request({ ":path": "/empty" });
      clientStreams.push(empty);
      empty.resume();
      empty.on("end", () => {
        // 4: the server resets the stream: both sides' error channels.
        const reset = client.request({ ":path": "/reset" });
        clientStreams.push(reset);
        reset.on("error", () => {});
        reset.on("close", () => {
          client.close();
          server.close(done);
        });
      });
    });
    // 1: a request made while the session is still connecting. Its writable
    // is corked until the stream initializes, so both chunks flush together
    // as one writev, and created is published before the stream starts. The
    // program's own 'connect' listener was registered first, so with Node's
    // registration order the stream's ready sequence follows it.
    const pending = client.request({ ":path": "/pending", ":method": "POST" });
    clientStreams.push(pending);
    pending.setEncoding("utf8");
    let pendingBody = "";
    pending.on("data", (d: string) => (pendingBody += d));
    pending.write("ab");
    pending.end("cd");
    pending.on("end", () => bodies.push({ stream: pending, text: pendingBody }));
  });
}

function runCompatServer(done: () => void): void {
  const server = http2.createServer((request: http2.Http2ServerRequest, response: http2.Http2ServerResponse) => {
    serverStreams.push(request.stream);
    response.setHeader("x-b", "2");
    response.end("compat");
  });
  server.listen(0, "127.0.0.1", () => {
    const port = (server.address() as AddressInfo).port;
    const client = http2.connect(`http://127.0.0.1:${port}`);
    client.on("connect", () => {
      const req = client.request({ ":path": "/compat" });
      clientStreams.push(req);
      req.resume();
      req.on("end", () => {
        client.close();
        server.close(done);
      });
    });
  });
}

runRawServer(() => {
  flush();
  runCompatServer(() => {
    flush();
    console.log("done");
  });
});
