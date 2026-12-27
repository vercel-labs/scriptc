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
  if (
    incoming.url === "/strict-literal" ||
    incoming.url === "/strict-record" ||
    incoming.url === "/strict-array"
  ) {
    outgoing.strictContentLength = true;
    try {
      if (incoming.url === "/strict-literal") {
        outgoing.writeHead(200, { "content-length": "5" });
      } else if (incoming.url === "/strict-array") {
        outgoing.writeHead(200, ["Content-Length", "5"]);
      } else {
        const declared: Record<string, string> = {};
        declared["content-length"] = "5";
        outgoing.writeHead(200, declared);
      }
      outgoing.end("abc");
      console.log("strict", incoming.url, "ok");
    } catch (error) {
      console.log(
        "strict",
        incoming.url,
        error instanceof Error
          ? `${error.name}:${(error as NodeJS.ErrnoException).code}:${error.message}`
          : "unexpected",
      );
      outgoing.destroy();
    }
    return;
  }
  if (incoming.url === "/strict-recover") {
    outgoing.strictContentLength = true;
    const declared: Record<string, string> = {};
    declared["Bad\nName"] = "x";
    declared["Transfer-Encoding"] = "chunked";
    try {
      outgoing.writeHead(200, declared);
      console.log("recover head ok");
    } catch (error) {
      console.log("recover head throw", (error as NodeJS.ErrnoException).code ?? "");
    }
    outgoing.setHeader("content-length", "5");
    try {
      outgoing.end("hello world");
      console.log("recover end ok");
    } catch (error) {
      console.log("recover end throw", (error as NodeJS.ErrnoException).code ?? "");
      outgoing.destroy();
    }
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
  const paths = [
    "/record",
    "/invalid",
    "/empty",
    "/keepalive",
    "/strict-literal",
    "/strict-record",
    "/strict-array",
    "/strict-recover",
  ];
  const next = (index: number): void => {
    if (index === paths.length) {
      server.close();
      return;
    }
    const path = paths[index] ?? "/";
    let settled = false;
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      run();
    };
    const outbound = request({ hostname: "127.0.0.1", port, path }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => {
        finish(() => {
          if (paths[index] === "/strict-recover") {
            console.log("recover client settled");
          } else {
            console.log(
              paths[index],
              response.statusCode,
              wire(response.rawHeaders as string[]),
              response.headers.connection,
              body,
            );
          }
          next(index + 1);
        });
      });
    });
    outbound.on("error", (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      finish(() => {
        if (paths[index] === "/strict-recover") {
          console.log("recover client settled");
        } else {
          console.log(paths[index], "error", `${error.name}:${code ?? ""}`);
        }
        next(index + 1);
      });
    });
    // A response that promises more bytes than it sends never ends; fail
    // deterministically instead of hanging the corpus.
    outbound.setTimeout(2000, () => {
      finish(() => {
        console.log(paths[index], "timeout");
        outbound.destroy();
        next(index + 1);
      });
    });
    outbound.end();
  };
  next(0);
});
