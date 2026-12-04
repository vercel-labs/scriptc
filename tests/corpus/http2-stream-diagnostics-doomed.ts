// The stream diagnostics channels for a request that never reaches the wire.
// Node publishes `created` when request() makes the stream and, when the
// peer's concurrency limit and a goaway kill it before it is sent, the same
// `close` then `error` its destroy publishes: a held-back request reports
// ERR_HTTP2_STREAM_ERROR, and a retry made from its error handler on the
// closed (but still alive) session reports ERR_HTTP2_GOAWAY_SESSION. The
// retry carries no bodySent/start — it never initializes — but its created
// message is the request's own headers.
import * as http2 from "node:http2";
import * as dc from "node:diagnostics_channel";
import type { AddressInfo } from "node:net";

const lines: string[] = [];
const names = [
  "http2.client.stream.created",
  "http2.client.stream.start",
  "http2.client.stream.bodyChunkSent",
  "http2.client.stream.bodySent",
  "http2.client.stream.finish",
  "http2.client.stream.close",
  "http2.client.stream.error",
];

interface Recorded {
  name: string;
  stream: any;
  path: string;
  method: string;
  authority: boolean;
  code: string;
}

const recorded: Recorded[] = [];
for (const name of names) {
  dc.subscribe(name, (msg: any) => {
    const error = msg.error as (Error & { code?: string }) | undefined;
    const headers = msg.headers as Record<string, unknown> | undefined;
    recorded.push({
      name: name.slice(name.lastIndexOf(".") + 1),
      stream: msg.stream,
      path: headers !== undefined && headers[":path"] !== undefined ? String(headers[":path"]) : "",
      method:
        headers !== undefined && headers[":method"] !== undefined
          ? String(headers[":method"])
          : "",
      authority: headers !== undefined && headers[":authority"] !== undefined,
      code: error !== undefined ? String(error.code) : "",
    });
  });
}

function report(label: string, stream: any): void {
  const mine = recorded.filter((r) => r.stream === stream);
  lines.push(`${label} sequence=${mine.map((r) => r.name).join(",")}`);
  for (const r of mine) {
    if (r.code !== "") lines.push(`${label} error=${r.code}`);
    if (r.name === "created" && r.path !== "")
      lines.push(`${label} created path=${r.path} method=${r.method} authority=${r.authority}`);
  }
}

function listen(server: http2.Http2Server): Promise<number> {
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );
}

function close(server: http2.Http2Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

const server = http2.createServer();
server.on("session", (session) => {
  session.on("error", () => {});
  session.settings({ maxConcurrentStreams: 1 });
});
server.on("stream", (stream, headers) => {
  const path = String(headers[":path"]);
  stream.on("error", () => {});
  stream.respond({ ":status": 200 });
  stream.write(`body-${path}`);
  if (path === "/one") {
    setTimeout(() => server.close(), 40);
    setTimeout(() => stream.end(), 80);
  } else {
    stream.end();
  }
});

const port = await listen(server);
let two: http2.ClientHttp2Stream | undefined;
let retry: http2.ClientHttp2Stream | undefined;
await new Promise<void>((resolve) => {
  const client = http2.connect(`http://127.0.0.1:${port}`);
  client.on("error", () => {});
  client.on("remoteSettings", (settings) => {
    if (settings.maxConcurrentStreams !== 1) return;
    const one = client.request({ ":path": "/one" });
    one.on("error", () => {});
    one.resume();
    two = client.request({ ":path": "/two" });
    two.on("error", () => {
      retry = client.request({ ":path": "/retry", "x-b": "2" });
      retry.on("error", () => {});
      retry.resume();
    });
    two.resume();
  });
  client.on("close", () => {
    setTimeout(() => {
      client.destroy();
      resolve();
    }, 50);
  });
});
if (two !== undefined) report("two", two);
if (retry !== undefined) report("retry", retry);
await close(server);

for (const line of lines.sort()) console.log(line);
