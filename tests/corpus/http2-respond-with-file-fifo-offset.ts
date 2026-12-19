// respondWithFile refuses a non-regular source that carries an offset or a
// length the way Node does: a FIFO cannot seek, so the refusal is
// ERR_HTTP2_SEND_FILE_NOSEEK (a directory stays ERR_HTTP2_SEND_FILE).
// Without options.onError the server stream fails with that code and the
// peer sees the NGHTTP2_INTERNAL_ERROR reset; with onError the callback
// receives the refusal and the program answers the stream itself. An
// onError that retries on the same stream with a second FIFO, without an
// offset or length, streams that FIFO once its writer connects, which
// happens only after the retry has begun.
import * as fs from "node:fs";
import * as http2 from "node:http2";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const lines: string[] = [];
const dir = fs.mkdtempSync(join(tmpdir(), "h2-fifo-offset-"));
const fifo = join(dir, "pipe");
const fifoA = join(dir, "pipe-a");
const fifoB = join(dir, "pipe-b");

const server = http2.createServer();
server.on("stream", (stream, headers) => {
  const path = headers[":path"];
  if (path === "/retry-fifo") {
    // A's writer only lets Node's open of A complete; B's writer is
    // spawned from onError, after the retry's respondWithFile call.
    const writerA = spawn("/bin/sh", ["-c", `exec 3>'${fifoA}'; sleep 2`], { stdio: "ignore" });
    writerA.on("error", () => {});
    stream.on("close", () => writerA.kill());
    const retry = (error: Error) => {
      lines.push(`${path} onError ${(error as NodeJS.ErrnoException).code} ${error.message}`);
      stream.respondWithFile(fifoB, { ":status": 200 });
      const writerB = spawn("/bin/sh", ["-c", `printf from-fifo-b > '${fifoB}'`], {
        stdio: "ignore",
      });
      writerB.on("error", () => {});
      stream.on("close", () => writerB.kill());
    };
    stream.respondWithFile(fifoA, { ":status": 200 }, { offset: 0, onError: retry });
    return;
  }
  // A writer lets Node's open of the FIFO complete; it is killed once the
  // stream closes, whether or not it connected.
  const writer = spawn("/bin/sh", ["-c", `exec 3>'${fifo}'; sleep 2`], { stdio: "ignore" });
  writer.on("error", () => {});
  stream.on("close", () => writer.kill());
  if (path === "/offset-onerror" || path === "/length-onerror") {
    const answer = (error: Error) => {
      lines.push(`${path} onError ${(error as NodeJS.ErrnoException).code} ${error.message}`);
      stream.respond({ ":status": 500 });
      stream.end("refused");
    };
    if (path === "/offset-onerror") {
      stream.respondWithFile(fifo, { ":status": 200 }, { offset: 1, onError: answer });
    } else {
      stream.respondWithFile(fifo, { ":status": 200 }, { length: 3, onError: answer });
    }
    return;
  }
  stream.on("error", (error) =>
    lines.push(`${path} stream error ${(error as NodeJS.ErrnoException).code} ${error.message}`),
  );
  stream.respondWithFile(fifo, { ":status": 200 }, { offset: 0 });
});

await new Promise<void>((resolve) => {
  spawn("mkfifo", [fifo, fifoA, fifoB], { stdio: "ignore" }).on("exit", () => resolve());
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const get = (path: string): Promise<void> =>
    new Promise((resolve) => {
      const request = client.request({ ":path": path });
      let body = "";
      request.setEncoding("utf8");
      request.on("response", (headers) => lines.push(`${path} response ${headers[":status"]}`));
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("error", (error) =>
        lines.push(`${path} request error ${(error as NodeJS.ErrnoException).code}`),
      );
      request.on("close", () => {
        lines.push(`${path} request close ${request.rstCode} body ${JSON.stringify(body)}`);
        resolve();
      });
      request.end();
    });
  void (async () => {
    await get("/offset");
    await get("/offset-onerror");
    await get("/length-onerror");
    await get("/retry-fifo");
    client.close(() => {
      server.close(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        for (const line of lines.sort()) console.log(line);
      });
    });
  })();
});
