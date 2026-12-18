import * as http from "node:http";
import * as net from "node:net";

let requested: any = null;

type Setup = (req: http.ClientRequest) => void;
async function run(label: string, setup: Setup, streaming: boolean): Promise<void> {
  const head = await new Promise<string>((resolve) => {
    const server = net.createServer((sock) => {
      let text = "";
      sock.on("data", (d) => {
        text += d.toString("latin1");
        const end = text.indexOf("\r\n\r\n");
        if (end >= 0) {
          sock.destroy();
          server.close(() => resolve(text.slice(0, end)));
        }
      });
      sock.on("error", () => {});
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      const req = http.request({ port, host: "127.0.0.1", method: "POST", path: "/" });
      req.on("error", () => {});
      setup(req);
      if (streaming) {
        req.write("abc");
        req.end();
      } else req.end("abc");
    });
  });
  const picked = head
    .split("\r\n")
    .filter((l) => /^(x-h|content-length|transfer-encoding):/i.test(l))
    .map((l) => l.toLowerCase());
  console.log(label, picked.join(" | ") || "(none)");
}
await run("scalar-cl-stream", (r) => r.setHeader("content-length", "3"), true);
await run("array-cl-stream", (r) => r.setHeader("content-length", ["3"]), true);
await run("cleared-array", (r) => {
  r.setHeader("content-length", ["3"]);
  const a = r.getHeader("content-length") as string[];
  a.length = 0;
}, true);
await run("empty-then-push", (r) => {
  r.setHeader("content-length", []);
  const a = r.getHeader("content-length") as string[];
  a.push("3");
}, true);
await run("hole-array", (r) => {
  r.setHeader("x-h", ["3"]);
  const a = r.getHeader("x-h") as string[];
  a.length = 2;
}, true);
await run("reentrant-value", (r) => {
  r.setHeader("x-h", [
    "1",
    {
      toString(): string {
        r.removeHeader("x-h");
        return "2";
      },
    },
  ] as any);
}, true);
await run("add-header-during-value", (r) => {
  requested = r;
  r.setHeader("x-a", "A");
  let calls = 0;
  r.setHeader("x-h", [
    "1",
    {
      toString(): string {
        calls++;
        if (calls === 2) requested.setHeader("x-new", "v");
        return "2";
      },
    },
  ] as any);
  setTimeout(() => {
    requested = null;
  }, 0);
}, true);
await run("array-te", (r) => r.setHeader("transfer-encoding", ["chunked"]), true);
await run("scalar-cl-enddata", (r) => r.setHeader("content-length", "3"), false);
