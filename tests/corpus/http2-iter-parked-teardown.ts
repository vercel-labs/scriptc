// Iterators over one HTTP/2 stream with a parked next() when the stream is
// torn down: one loop leaves early (its return destroys the stream) and one
// peer reset. Every parked read settles with the stream's error or the
// AbortError, and the program finishes on its own.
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
  server.on("stream", (stream) => {
    stream.on("error", () => {});
    stream.respond({ ":status": 200 });
    stream.write("chunk");
    setTimeout(() => stream.close(2), 80);
  });
  const port = await listen(server);
  const client = http2.connect(`http://127.0.0.1:${port}`);
  client.on("error", () => {});
  const request = client.request({ ":path": "/" });
  request.on("error", () => {});
  await new Promise<void>((resolve) => {
    let settled = 0;
    const done = (): void => {
      settled++;
      if (settled === 2) resolve();
    };
    void (async () => {
      try {
        for await (const chunk of request) {
          lines.push(`A chunk ${String(chunk)}`);
          break;
        }
        lines.push("A loop done");
      } catch (error) {
        const err = error as Error & { code?: string };
        lines.push(`A error ${String(err.code)}`);
      }
      done();
    })();
    void (async () => {
      try {
        for await (const chunk of request) {
          lines.push(`B chunk ${String(chunk)}`);
        }
        lines.push("B loop done");
      } catch (error) {
        const err = error as Error & { code?: string };
        lines.push(`B error ${String(err.code)}`);
      }
      done();
    })();
    setTimeout(() => {
      lines.push("watchdog");
      resolve();
    }, 2000);
  });
  client.destroy();
  await close(server);
}

for (const line of lines.sort()) console.log(line);
