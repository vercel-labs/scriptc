// respondWithFile's runtime-owned descriptor is close-on-exec: a child
// spawned while it is open must not inherit it.
import { execFileSync } from "node:child_process";
import * as http2 from "node:http2";
import type { AddressInfo } from "node:net";

const target = process.argv[2];
const listOpenFiles =
  'for entry in /proc/self/fd/*; do readlink "$entry" || true; done 2>/dev/null';
const server = http2.createServer();
server.on("stream", (stream) => {
  stream.respondWithFile(
    target,
    { ":status": 200 },
    {
      statCheck: () => {
        const links = execFileSync("/bin/sh", ["-c", listOpenFiles], { encoding: "utf8" });
        console.log("inherited", links.split("\n").includes(target));
        return true;
      },
    },
  );
});
server.listen(0, "127.0.0.1", () => {
  const client = http2.connect(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const request = client.request({ ":path": "/" });
  let body = "";
  request.setEncoding("utf8");
  request.on("data", (chunk: string) => {
    body += chunk;
  });
  request.on("close", () => {
    console.log("body", JSON.stringify(body), request.rstCode);
    client.close(() => server.close());
  });
  request.end();
});
