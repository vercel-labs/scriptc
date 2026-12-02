// net.connect with a numeric STRING port stays TCP: Node reads a string that
// parses as a number as the port, uses a string second argument as the host,
// and accepts the connect listener as the last argument. The Unix path form
// keeps working for a non-numeric string.
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const tcp = createServer((socket) => socket.end("tcp\n"));
await new Promise((resolve) => tcp.listen(0, "127.0.0.1", resolve));
const { port } = tcp.address();
const portString = String(port);

function receive(client) {
  return new Promise((resolve, reject) => {
    client.setEncoding("utf8");
    let out = "";
    client.on("data", (chunk) => (out += chunk));
    client.on("end", () => resolve(out.trim()));
    client.on("error", reject);
  });
}

const plain = connect(portString, "127.0.0.1");
console.log(`string-port-host ${await receive(plain)}`);

const withCallback = connect(portString, "127.0.0.1", () => {});
console.log(`string-port-host-callback ${await receive(withCallback)}`);

const options = connect(portString, { host: "127.0.0.1" }, () => {});
console.log(`string-port-options ${await receive(options)}`);

const onlyPort = connect(portString);
console.log(`string-port-only ${await receive(onlyPort)}`);
await new Promise((resolve) => tcp.close(resolve));

const path = join(tmpdir(), `net-connect-string-${process.pid}.sock`);
const unix = createServer((socket) => socket.end("unix\n"));
await new Promise((resolve) => unix.listen(path, resolve));
const pathClient = connect(path);
console.log(`path ${await receive(pathClient)}`);
await new Promise((resolve) => unix.close(resolve));
