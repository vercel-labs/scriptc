// net.connect(path): a string first argument is a Unix socket path when it
// reads as one (Node's isPipeName), not a port. The client talks over the
// socket path, and a string with no path separator is read as a port number.
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const path = join(tmpdir(), `net-connect-path-${process.pid}.sock`);
const server = createServer((socket) => {
  socket.setEncoding("utf8");
  socket.once("data", (chunk) => {
    socket.end(String(chunk).toUpperCase());
  });
});
await new Promise((resolve) => server.listen(path, resolve));

const reply = await new Promise((resolve, reject) => {
  const client = connect(path);
  client.setEncoding("utf8");
  let out = "";
  client.on("connect", () => client.write("hello\n"));
  client.on("data", (chunk) => (out += chunk));
  client.on("end", () => resolve(out.trim()));
  client.on("error", reject);
});
console.log(`reply ${reply}`);

const missing = await new Promise((resolve) => {
  const client = connect(join(tmpdir(), `net-connect-missing-${process.pid}.sock`));
  client.on("error", (error) => resolve(error.code ?? "unknown"));
});
console.log(`missing ${missing}`);

const refused = await new Promise((resolve) => {
  const client = connect("1");
  client.on("error", (error) => resolve(error.code ?? "unknown"));
});
console.log(`numeric-string-port ${refused}`);

await new Promise((resolve) => server.close(() => resolve()));
