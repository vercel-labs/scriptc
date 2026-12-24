// respondWithFile refuses a directory as the response source the way Node
// does: without options.onError the server stream fails with
// ERR_HTTP2_SEND_FILE and the peer sees the NGHTTP2_INTERNAL_ERROR reset;
// with onError the callback receives the refusal, the stream stays open, and
// the program answers it. respondWithFD's descriptor belongs to the caller:
// statCheck runs on a directory descriptor and a false return cancels the
// response.
import * as fs from "node:fs";
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const lines: string[] = [];
const directory = fs.mkdtempSync(join(tmpdir(), "h2-respond-with-directory-"));
const server = http2.createServer();
server.on("stream", (stream, headers) => {
  if (headers[":path"] === "/fd") {
    // respondWithFD's descriptor belongs to the caller, so the type is not
    // checked: statCheck runs on a directory descriptor and can cancel the
    // response, leaving the stream for the program to answer.
    const fd = fs.openSync(directory, "r");
    stream.respondWithFD(fd, { ":status": 200 }, {
      statCheck: () => {
        lines.push("fd statCheck");
        return false;
      },
    });
    stream.on("close", () => fs.closeSync(fd));
    setTimeout(() => {
      stream.respond({ ":status": 204 });
      stream.end();
    }, 10);
    return;
  }
  if (headers[":path"] === "/onerror") {
    stream.respondWithFile(directory, { ":status": 200 }, {
      onError: (error) => {
        lines.push(`onError ${(error as NodeJS.ErrnoException).code} ${error.message}`);
        stream.respond({ ":status": 500 });
        stream.end("refused");
      },
    });
    return;
  }
  stream.on("error", (error) => lines.push(`stream error ${(error as NodeJS.ErrnoException).code}`));
  stream.respondWithFile(directory, { ":status": 200 });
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
    await get("/");
    await get("/onerror");
    await get("/fd");
    fs.rmSync(directory, { recursive: true, force: true });
    client.close(() => {
      server.close(() => {
        for (const line of lines.sort()) console.log(line);
      });
    });
  })();
});
