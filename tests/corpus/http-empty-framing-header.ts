// A framing header the program sets to an empty array is not sent: Node's
// client still frames the body (chunked), and so must this one. The raw
// bytes the peer receives are captured and the framing lines printed.
import * as http from "node:http";
import * as net from "node:net";
import type { AddressInfo } from "node:net";

const lines: string[] = [];

function capture(mode: string): Promise<string[]> {
  return new Promise((resolve) => {
    const framing: string[] = [];
    const server = net.createServer((sock) => {
      let buf = "";
      sock.on("data", (chunk) => {
        buf += chunk.toString();
        const head = buf.indexOf("\r\n\r\n");
        if (head >= 0 && framing.length === 0) {
          for (const line of buf.slice(0, head).split("\r\n")) {
            const lower = line.toLowerCase();
            if (lower.startsWith("content-length") || lower.startsWith("transfer-encoding")) {
              framing.push(line.toLowerCase().startsWith("transfer-encoding") ? "chunked" : "length");
            }
          }
          framing.push("head");
        }
        if (buf.includes("0\r\n\r\n") || (head >= 0 && buf.length > head + 4)) {
          sock.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n");
        }
      });
      sock.on("error", () => {});
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      const req = http.request({ port, host: "127.0.0.1", method: "POST", path: "/" });
      if (mode === "content-length") req.setHeader("content-length", []);
      else if (mode === "transfer-encoding") req.setHeader("transfer-encoding", []);
      else req.setHeader("content-length", ["3"]);
      req.on("error", () => {});
      req.write("abc");
      req.end();
      setTimeout(() => {
        server.close();
        resolve(framing);
      }, 300);
    });
  });
}

for (const mode of ["content-length", "transfer-encoding", "content-length-one"]) {
  const framing = await capture(mode);
  lines.push(`${mode} ${framing.sort().join(",")}`);
}

for (const line of lines.sort()) console.log(line);
