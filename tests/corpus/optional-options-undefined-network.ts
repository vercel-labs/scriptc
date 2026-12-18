// RequestInit and http.request options members that accept an explicit
// undefined passed through optional parameters: headers, signal, timeout.
import * as http from "node:http";

function withServer(fn: (port: number) => Promise<string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req: http.IncomingMessage, res: http.ServerResponse) => {
      res.setHeader("x-probe", req.headers["x-probe"] ?? "none");
      res.end();
    });
    server.listen(0, "127.0.0.1", async () => {
      try {
        const port = (server.address() as { port: number }).port;
        resolve(await fn(port));
      } catch (error) {
        reject(error);
      } finally {
        server.close();
      }
    });
  });
}

function request(port: number, timeoutMs?: number, headers?: http.OutgoingHttpHeaders): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: "/", timeout: timeoutMs, headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(`${res.statusCode}:${res.headers["x-probe"]}`));
    });
    req.on("error", reject);
    req.end();
  });
}

function fetchProbe(port: number, headers?: Record<string, string>, signal?: AbortSignal): Promise<string> {
  return fetch(`http://127.0.0.1:${port}/`, { headers, signal }).then((res) => {
    void res.body?.cancel();
    return `${res.status}:${res.headers.get("x-probe")}`;
  });
}

console.log("http", await withServer(async (port) => {
  return [
    await request(port),
    await request(port, undefined, undefined),
    await request(port, 5000, { "x-probe": "http" }),
  ].join(",");
}));

console.log("fetch", await withServer(async (port) => {
  return [
    await fetchProbe(port),
    await fetchProbe(port, undefined, undefined),
    await fetchProbe(port, { "x-probe": "fetch" }, new AbortController().signal),
  ].join(",");
}));
