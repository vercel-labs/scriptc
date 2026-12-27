// http2.connect parses its authority with Node's WHATWG URL parser before any
// socket exists, so the parser's answer decides which errors a program sees:
// an authority it cannot hold (a port that is not digits below 65536, a
// missing or empty host, a space in the host, a bare host with no scheme) is
// a catchable "Invalid URL" TypeError, a scheme other than http/https is
// ERR_HTTP2_UNSUPPORTED_PROTOCOL as the parser lowercases it, and the forms
// the parser normalizes — padded whitespace, extra slashes, userinfo, an
// uppercase scheme, a query or fragment — connect as usual.
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

const attempt = (label: string, authority: string): void => {
  try {
    const session = http2.connect(authority);
    session.on("error", () => {});
    session.destroy();
    lines.push(`${label} accepted`);
  } catch (error) {
    const refused = error as NodeJS.ErrnoException;
    lines.push(`${label} ${refused.name} ${refused.code} ${refused.message}`);
  }
};

attempt("port-out-of-range", "http://127.0.0.1:70000");
attempt("port-limit", "http://127.0.0.1:65536");
attempt("port-alpha", "http://127.0.0.1:abc");
attempt("port-negative", "http://127.0.0.1:-1");
attempt("port-junk", "http://127.0.0.1:80x");
attempt("host-empty", "http://:8080");
attempt("host-space", "http://exa mple:8080");
attempt("no-scheme", "127.0.0.1:8080");
attempt("scheme-other", "FTP://127.0.0.1");

const server = http2.createServer();
server.on("stream", (stream) => {
  stream.respond({ ":status": 200 });
  stream.end("ok");
});

server.listen(0, "127.0.0.1", () => {
  const port = (server.address() as AddressInfo).port;
  const forms: [string, string][] = [
    ["plain", `http://127.0.0.1:${port}`],
    ["padded", ` http://127.0.0.1:${port} `],
    ["slashes", `http:///127.0.0.1:${port}`],
    ["uppercase", `HTTP://127.0.0.1:${port}`],
    ["userinfo", `http://user:pass@127.0.0.1:${port}`],
    ["query", `http://127.0.0.1:${port}/?x=1#frag`],
  ];
  const connect = (label: string, authority: string): Promise<void> =>
    new Promise((resolve) => {
      const session = http2.connect(authority);
      session.on("error", (error) => {
        lines.push(`${label} session error ${(error as NodeJS.ErrnoException).code}`);
        resolve();
      });
      const request = session.request({ ":path": "/" });
      let status = 0;
      let body = "";
      request.setEncoding("utf8");
      request.on("response", (headers) => {
        status = Number(headers[":status"]);
      });
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("error", (error) =>
        lines.push(`${label} request error ${(error as NodeJS.ErrnoException).code}`),
      );
      request.on("close", () => {
        lines.push(`${label} ${status} ${JSON.stringify(body)}`);
        session.close(() => resolve());
      });
      request.end();
    });
  void (async () => {
    for (const [label, authority] of forms) await connect(label, authority);
    server.close(() => {
      for (const line of lines.sort()) console.log(line);
    });
  })();
});
