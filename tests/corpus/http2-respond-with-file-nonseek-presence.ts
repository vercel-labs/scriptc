// respondWithFile refuses a non-regular source whenever the options spell
// an offset or a length at all, as Node's `!== undefined` test does: on
// /dev/null, { offset: -1 }, { offset: NaN } and { length: -1 } each answer
// ERR_HTTP2_SEND_FILE_NOSEEK before statCheck runs, so statCheck is never
// called. Without either option, or with { offset: undefined } spelled out
// (absent by Node's test), the source streams and statCheck runs. An
// onError that retries on the same stream with a regular file streams it.
import * as fs from "node:fs";
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const lines: string[] = [];
const dir = fs.mkdtempSync(join(tmpdir(), "h2-nonseek-presence-"));
const regular = join(dir, "body.txt");
fs.writeFileSync(regular, "retried");

const server = http2.createServer();
server.on("stream", (stream, headers) => {
  const path = String(headers[":path"]);
  const check = () => {
    lines.push(`${path} statCheck`);
    return true;
  };
  const answer = (error: Error) => {
    lines.push(`${path} onError ${(error as NodeJS.ErrnoException).code} ${error.message}`);
    stream.respond({ ":status": 500 });
    stream.end("refused");
  };
  const retry = (error: Error) => {
    lines.push(`${path} onError ${(error as NodeJS.ErrnoException).code}`);
    stream.respondWithFile(regular, { ":status": 200 });
  };
  if (path === "/offset-neg") {
    stream.respondWithFile("/dev/null", { ":status": 200 }, { offset: -1, statCheck: check, onError: answer });
  } else if (path === "/offset-nan") {
    stream.respondWithFile("/dev/null", { ":status": 200 }, { offset: NaN, statCheck: check, onError: answer });
  } else if (path === "/length-neg") {
    stream.respondWithFile("/dev/null", { ":status": 200 }, { length: -1, statCheck: check, onError: answer });
  } else if (path === "/offset-undefined") {
    stream.respondWithFile(
      "/dev/null",
      { ":status": 200 },
      { offset: undefined, statCheck: check, onError: answer },
    );
  } else if (path === "/retry") {
    stream.respondWithFile("/dev/null", { ":status": 200 }, { offset: -1, statCheck: check, onError: retry });
  } else {
    stream.respondWithFile("/dev/null", { ":status": 200 }, { statCheck: check, onError: answer });
  }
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
    await get("/offset-neg");
    await get("/offset-nan");
    await get("/length-neg");
    await get("/offset-undefined");
    await get("/retry");
    await get("/plain");
    client.close(() => {
      server.close(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        for (const line of lines) console.log(line);
      });
    });
  })();
});
