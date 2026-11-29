// The session's default maxSessionMemory (10 MB) bounds what its streams
// hold: a client that keeps thousands of large-header streams open is
// refused with ENHANCE_YOUR_CALM and the session ends instead of growing
// without bound. The lines pin the refusal, both session errors and the end.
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
  const server = http2.createServer({ settings: { maxConcurrentStreams: 100000 } });
  server.on("session", (session) => {
    session.on("error", (error) => {
      const err = error as Error & { code?: string };
      lines.push(`server error ${String(err.code)}`);
    });
  });
  server.on("stream", (stream) => {
    stream.on("error", () => {});
    // never respond: the streams stay open and hold the session's memory
  });
  const port = await listen(server);
  const client = http2.connect(`http://127.0.0.1:${port}`);
  client.on("error", (error) => {
    const err = error as Error & { code?: string };
    lines.push(`client error ${String(err.code)}`);
  });
  const big = "x".repeat(8000);
  let refused = false;
  for (let i = 0; i < 3000; i++) {
    let request: http2.ClientHttp2Stream | null = null;
    try {
      request = client.request({ ":path": `/s${i}`, "x-big": big });
    } catch {
      request = null; // the session ended under the loop
    }
    if (request === null) continue;
    const req = request;
    req.on("error", (error) => {
      const err = error as Error & { code?: string };
      if (String(err.message).includes("ENHANCE_YOUR_CALM")) refused = true;
    });
  }
  await new Promise<void>((resolve) => {
    setTimeout(() => {
      lines.push(`refused ${String(refused)}`);
      lines.push("done");
      resolve();
    }, 3000);
  });
  client.destroy();
  await close(server);
}

for (const line of lines.sort()) console.log(line);
