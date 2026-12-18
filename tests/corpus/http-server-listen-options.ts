// server.listen(options) with Node's documented option bag: the typed lane
// carries port/host/ipv6Only/reusePort, and the rest (backlog, exclusive,
// readableAll/writableAll on a Unix socket, an abort signal) reach the same
// runtime listen ladder an options variable takes.
import * as http from "node:http";
import { statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const makeServer = (): http.Server =>
  http.createServer((_req, res) => {
    res.end("ok");
  });

void (async () => {
  {
    const server = makeServer();
    await new Promise<void>((resolve) => {
      server.listen({ port: 0, host: "127.0.0.1", backlog: 8 }, () => {
        const address = server.address();
        console.log(
          "backlog",
          address !== null && typeof address !== "string" ? address.port > 0 : false,
        );
        server.close(() => resolve());
      });
    });
  }
  {
    const server = makeServer();
    await new Promise<void>((resolve) => {
      server.listen({ port: 0, host: "127.0.0.1", exclusive: true }, () => {
        console.log("exclusive", server.listening);
        server.close(() => resolve());
      });
    });
  }
  {
    const server = makeServer();
    const controller = new AbortController();
    await new Promise<void>((resolve) => {
      server.on("close", () => {
        console.log("signal close", server.listening);
        resolve();
      });
      server.listen({ port: 0, host: "127.0.0.1", signal: controller.signal }, () => {
        controller.abort();
      });
    });
  }
  {
    const path = join(tmpdir(), `scriptc-listen-options-${process.pid}.sock`);
    const server = makeServer();
    await new Promise<void>((resolve) => {
      server.listen({ path, readableAll: true, writableAll: true }, () => {
        console.log("path mode", (statSync(path).mode & 0o777).toString(8), server.listening);
        server.close(() => {
          try {
            unlinkSync(path);
          } catch {
            /* already gone */
          }
          resolve();
        });
      });
    });
  }
  {
    const attempt = (label: string, start: () => void): void => {
      try {
        start();
        console.log(label, "ok");
      } catch (err) {
        const e = err as { code?: string; message?: string };
        console.log(label, "throws", String(e.code), String(e.message));
      }
    };
    attempt("empty", () => {
      makeServer().listen({});
    });
    attempt("host-only", () => {
      makeServer().listen({ host: "127.0.0.1" });
    });
  }
  {
    const server = makeServer();
    await new Promise<void>((resolve) => {
      server.listen({ port: 0, host: "127.0.0.1", ipv6Only: false }, () => {
        const address = server.address();
        console.log(
          "typed lane",
          address !== null && typeof address !== "string" ? address.port > 0 : false,
        );
        server.close(() => resolve());
      });
    });
  }
})();
