// A GOAWAY received while the peer's concurrency limit holds a request back
// does not cancel that request: it stays queued and goes out as soon as its
// slot frees (Node keeps the held block below the session's goaway state),
// and the closing peer refuses it with REFUSED_STREAM — so a graceful
// shutdown still finishes instead of leaving the request queued forever.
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
  const server = http2.createServer();
  server.on("session", (session) => {
    session.on("error", () => {});
    // the peer's limit: one request at a time
    session.settings({ maxConcurrentStreams: 1 });
  });
  server.on("stream", (stream, headers) => {
    const path = String(headers[":path"]);
    lines.push(`server stream ${path}`);
    stream.on("error", () => lines.push(`server stream error ${path}`));
    stream.respond({ ":status": 200 });
    stream.write(`body-${path}`);
    if (path === "/one") {
      setTimeout(() => {
        lines.push("server close()");
        server.close();
      }, 40);
      setTimeout(() => {
        lines.push("server end /one");
        stream.end();
      }, 80);
    } else {
      stream.end();
    }
  });
  const port = await listen(server);
  await new Promise<void>((resolve) => {
    const client = http2.connect(`http://127.0.0.1:${port}`);
    client.on("error", () => {});
    client.on("remoteSettings", (settings) => {
      if (settings.maxConcurrentStreams !== 1) return;
      const one = client.request({ ":path": "/one" });
      one.on("error", (error) => {
        const err = error as Error & { code?: string };
        lines.push(`client /one error ${err.code} ${err.message}`);
      });
      one.on("data", (chunk: Buffer) => lines.push(`client /one data ${String(chunk)}`));
      one.on("end", () => lines.push("client /one end"));
      // the server's limit is full: this one is held back
      const two = client.request({ ":path": "/two" });
      two.on("error", (error) => {
        const err = error as Error & { code?: string };
        lines.push(`client /two error ${err.code} ${err.message}`);
      });
      two.on("close", () => lines.push(`client /two close rst=${two.rstCode}`));
      two.on("response", () => lines.push("client /two response"));
      two.on("data", () => lines.push("client /two data"));
      two.on("end", () => lines.push("client /two end"));
    });
    client.on("goaway", (code, last) => lines.push(`client goaway ${code} last=${last}`));
    client.on("close", () => {
      lines.push("client session closed");
      resolve();
    });
    setTimeout(() => {
      lines.push("watchdog");
      resolve();
    }, 3000);
  });
  await close(server);
}

for (const line of lines.sort()) console.log(line);
