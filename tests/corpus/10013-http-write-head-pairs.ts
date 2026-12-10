// writeHead(status, record): the wire-only record path, differently cased
// keys as separate lines, and a failed record leaving no partial headers.

import { createServer, request } from "node:http";

function outcome(fn: () => void): string {
  try {
    fn();
    return "ok";
  } catch (error) {
    if (error instanceof Error) return `${error.name}:${(error as NodeJS.ErrnoException).code}:${error.message}`;
    return "unexpected error";
  }
}

const server = createServer((incoming, outgoing) => {
  if (incoming.url === "/record") {
    const headers: Record<string, string> = {};
    headers["X-One"] = "1";
    headers["x-one"] = "2";
    headers["content-type"] = "text/plain";
    outgoing.writeHead(201, headers);
    console.log("record headers", JSON.stringify(outgoing.getHeaders()));
    outgoing.end("record");
    return;
  }
  if (incoming.url === "/invalid") {
    console.log("invalid", outcome(() => outgoing.writeHead(200, { "X-Bad\n": "v" })));
    console.log("after invalid", JSON.stringify(outgoing.getHeaders()));
    outgoing.writeHead(200, { "X-Ok": "1" });
    outgoing.end("recovered");
    return;
  }
  if (incoming.url === "/keepalive") {
    console.log("sk-before", outgoing.shouldKeepAlive);
    outgoing.shouldKeepAlive = false;
    console.log("sk-false", outgoing.shouldKeepAlive);
    outgoing.setHeader("content-length", "2");
    outgoing.writeHead(200);
    outgoing.end("ok");
    return;
  }
  outgoing.writeHead(204, { "X-Empty": "" });
  outgoing.end();
});

function wire(headers: string[]): string {
  const out: string[] = [];
  for (let i = 0; i + 1 < headers.length; i += 2) {
    const name = headers[i]!.toLowerCase();
    if (name === "date" || name === "connection" || name === "keep-alive" || name === "transfer-encoding") continue;
    out.push(headers[i] + "=" + headers[i + 1]);
  }
  return out.join("|");
}

server.listen(0, () => {
  const port = server.address().port;
  const paths = ["/record", "/invalid", "/empty", "/keepalive"];
  const next = (index: number): void => {
    if (index === paths.length) {
      server.close();
      return;
    }
    const path = paths[index] ?? "/";
    const outbound = request({ hostname: "127.0.0.1", port, path }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => {
        console.log(
          paths[index],
          response.statusCode,
          wire(response.rawHeaders as string[]),
          response.headers.connection,
          body,
        );
        next(index + 1);
      });
    });
    outbound.on("error", (error) => {
      console.log(paths[index], "error", error.message);
      next(index + 1);
    });
    outbound.end();
  };
  next(0);
});
