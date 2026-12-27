// @normalize-pid
import * as fs from "node:fs";
import * as http2 from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";

const dir = fs.mkdtempSync(join(tmpdir(), "h2tsrc-"));
const file = join(dir, "body.txt");
fs.writeFileSync(file, "0123456789");

const describe = (error: unknown): string => {
  const err = error as { code: string; message: string };
  const kind =
    error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError" : "Error";
  return `throw ${kind} ${err.code} ${JSON.stringify(err.message)}`;
};

const run = async (
  label: string,
  handler: (stream: http2.ServerHttp2Stream, lines: string[]) => void,
  method = "GET",
): Promise<void> => {
  const lines: string[] = [];
  const server = http2.createServer();
  server.on("stream", (stream) => {
    stream.on("error", (error: NodeJS.ErrnoException) => lines.push(`stream error ${error.code}`));
    try {
      handler(stream, lines);
    } catch (error) {
      lines.push(describe(error));
      if (stream.destroyed) return;
      if (!stream.headersSent) stream.respond({ ":status": 500 });
      stream.end("err");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  await new Promise<void>((resolve) => client.on("connect", () => resolve()));
  const request = client.request({ ":path": "/go", ":method": method });
  let body = "";
  let status = "";
  request.setEncoding("utf8");
  request.on("response", (headers) => (status = `${headers[":status"]}`));
  request.on("data", (chunk: string) => (body += chunk));
  request.on("error", (error: NodeJS.ErrnoException) => lines.push(`client error ${error.code}`));
  await new Promise<void>((resolve) => {
    request.on("end", resolve);
    request.on("close", resolve);
    request.end();
  });
  await new Promise<void>((resolve) => client.close(resolve));
  await new Promise<void>((resolve) => server.close(resolve));
  console.log(label, status, JSON.stringify(body), lines.join(" | "));
};

const open = (flags: string): number => fs.openSync(file, flags);

await run("fd", (stream) => {
  const fd = open("r");
  stream.respondWithFD(fd, { ":status": 200, "x-a": "1" });
  stream.on("close", () => fs.closeSync(fd));
});

await run("fd offset", (stream) => {
  const fd = open("r");
  stream.respondWithFD(fd, { ":status": 200 }, { offset: 3, length: 4 });
  stream.on("close", () => fs.closeSync(fd));
});

await run("file", (stream) => {
  stream.respondWithFile(file, { ":status": 200, "x-m": "file" }, { offset: 6, length: 4 });
});

await run("statCheck edits", (stream) => {
  stream.respondWithFile(file, { ":status": 200 }, {
    statCheck: (stat, headers) => {
      headers["content-type"] = "text/plain";
      return stat.size > 0;
    },
  });
});

await run("statCheck cancels", (stream, lines) => {
  stream.respondWithFile(file, { ":status": 200 }, {
    statCheck: () => {
      lines.push("statCheck false");
      setTimeout(() => {
        stream.respond({ ":status": 418 });
        stream.end("cancelled");
      }, 0);
      return false;
    },
  });
});

await run("missing with onError", (stream, lines) => {
  stream.respondWithFile(join(dir, "absent.txt"), { ":status": 200 }, {
    onError: (error) => {
      lines.push(`onError ${error.code}`);
      stream.respond({ ":status": 404 });
      stream.end("missing");
    },
  });
});

await run("waitForTrailers", (stream, lines) => {
  stream.respondWithFile(file, { ":status": 200 }, { waitForTrailers: true });
  stream.on("wantTrailers", () => {
    lines.push("wantTrailers");
    stream.sendTrailers({ "x-t": "1" });
  });
});

await run("payload forbidden", (stream) => {
  stream.respondWithFD(open("r"), { ":status": 304 });
});

await run("headers sent", (stream) => {
  stream.respond({ ":status": 200 });
  stream.respondWithFile(file, { ":status": 200 });
});

await run("destroyed", (stream) => {
  stream.destroy();
  stream.respondWithFile(file, { ":status": 200 });
});

await run("priority", (stream) => {
  stream.priority({ weight: 2 });
  stream.respond({ ":status": 200 });
  stream.end("p");
});
