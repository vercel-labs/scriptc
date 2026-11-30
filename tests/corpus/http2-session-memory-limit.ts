// The session's default maxSessionMemory (10 MB) bounds what its streams
// hold. A stream that would pass the limit on its own is refused on its own
// (REFUSED_STREAM), and the session plus every stream it already carries
// stay alive — Node's shape for it, unlike a session that ends.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

function listen(server: http2.Http2Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

function close(server: http2.Http2Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

{
  const server = http2.createServer({
    settings: { maxConcurrentStreams: 100000, maxHeaderListSize: 20000000 },
  });
  server.on("session", (session) => {
    session.on("error", () => {});
  });
  server.on("stream", (stream) => {
    stream.on("error", () => {});
    // never respond: the streams stay open and hold the session's memory
  });
  const port = await listen(server);
  const client = http2.connect(`http://127.0.0.1:${port}`);
  client.on("error", () => {});
  const small: http2.ClientHttp2Stream[] = [];
  for (let i = 0; i < 3; i++) {
    const request = client.request({ ":path": `/small${i}` });
    request.on("error", () => {});
    small.push(request);
  }
  await new Promise<void>((resolve) => {
    setTimeout(() => {
      // one block larger than the whole budget: refused alone
      const big = client.request({ ":path": "/big", "x-big": "y".repeat(12_000_000) });
      big.on("error", (error) => {
        const err = error as Error & { code?: string };
        lines.push(`big error ${String(err.code)} ${err.message}`);
      });
      big.on("close", () => lines.push(`big close rst=${big.rstCode}`));
      setTimeout(() => {
        lines.push(`session destroyed=${client.destroyed}`);
        for (let i = 0; i < small.length; i++) {
          lines.push(`small${i} destroyed=${small[i]!.destroyed} closed=${small[i]!.closed}`);
        }
        client.destroy();
        resolve();
      }, 800);
    }, 150);
  });
  await close(server);
}

for (const line of lines.sort()) console.log(line);
