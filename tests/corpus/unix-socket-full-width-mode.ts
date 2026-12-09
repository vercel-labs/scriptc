// A Unix socket name that fills sockaddr_un.sun_path exactly (no trailing NUL)
// is accepted, bound and published with readableAll/writableAll, and a client
// can connect to it. Publishing must use the path's own terminated buffer.
import * as net from "node:net";
import * as fs from "node:fs";
import * as os from "node:os";
import { join } from "node:path";

const width = process.platform === "darwin" ? 104 : 108;
const dir = fs.mkdtempSync(join(os.tmpdir(), "sc-unix-full-"));
const base = join(dir, "s");
const path = base + "p".repeat(width - base.length);

const server = net.createServer((socket) => socket.end("ok"));
server.listen({ path, readableAll: true, writableAll: true }, () => {
  const client = net.connect(path);
  let data = "";
  client.setEncoding("utf8");
  client.on("data", (chunk: string) => {
    data += chunk;
  });
  client.on("end", () => {
    console.log("pathlen", path.length, "data", data, "exists", fs.existsSync(path));
    client.destroy();
    server.close(() => fs.rmSync(dir, { recursive: true, force: true }));
  });
});
